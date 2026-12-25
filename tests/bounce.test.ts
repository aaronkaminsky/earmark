import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Each test runs dozens of git commands, which can pass the usual 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

// The script runs against a throwaway clone, with stand-ins for npm, launchctl and the install script that log their calls.
let root: string, origin: string, clone: string, env: NodeJS.ProcessEnv;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
const put = (repo: string, file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const executable = (path: string, body: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
};
const publish = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) put(origin, file, text);
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "change");
};
/** Runs bounce, and says which of the slow steps it took. */
const bounce = (opts: { args?: string[]; fail?: string; stopped?: boolean } = {}) => {
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  const r = spawnSync("bash", [join(clone, "scripts/bounce.sh"), ...(opts.args ?? [])], {
    cwd: root, encoding: "utf8", env: { ...env, CALLS: log, FAIL: opts.fail ?? "none", STOPPED: opts.stopped ? "1" : "" },
  });
  return { code: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bounce-"));
  origin = join(root, "origin");
  clone = join(root, "clone");
  const bin = join(root, "bin");
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  executable(join(bin, "npm"), 'echo "npm $*" >> "$CALLS"; [[ "npm $*" != "$FAIL" ]] || exit 1; if [[ "$1" == ci ]]; then rm -rf node_modules; mkdir node_modules; fi');
  executable(join(bin, "launchctl"), '[[ -z "$STOPPED" ]]');
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  executable(join(origin, "scripts/install-app-agent.sh"), 'echo install >> "$CALLS"; [[ install != "$FAIL" ]] || exit 1; mkdir -p build');
  mkdirSync(join(origin, "scripts"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "../scripts/bounce.sh"), join(origin, "scripts/bounce.sh"));
  publish({ ".gitignore": "node_modules/\nbuild/\ndata/\n.env\n", "package-lock.json": "1", "app/a.ts": "1", "drizzle/0.sql": "1", "README.md": "1" });
  git(root, "clone", "-q", origin, clone);
  put(clone, "data/app.db", "library");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the first run takes every step, and a second with nothing new takes none", () => {
  expect(bounce()).toMatchObject({ code: 0, calls: ["npm ci", "npm run backup", "install"] });
  const again = bounce();
  expect(again).toMatchObject({ code: 0, calls: [] });
  expect(again.out).toContain("already up to date");
});

test("each kind of change takes only the steps it needs", () => {
  bounce();
  publish({ "app/a.ts": "2" });
  expect(bounce().calls).toEqual(["install"]);
  expect(readFileSync(join(clone, "app/a.ts"), "utf8")).toBe("2");
  publish({ "package-lock.json": "2" });
  expect(bounce().calls).toEqual(["npm ci", "install"]);
  publish({ "drizzle/1.sql": "1" });
  expect(bounce().calls).toEqual(["npm run backup", "install"]);
  publish({ "README.md": "2", "docs/a.md": "1", "tests/a.test.ts": "1", "e2e/a.spec.ts": "1" });
  expect(bounce()).toMatchObject({ code: 0, calls: [] });
});

test("a changed .env, a stopped app or --force restarts it with no new code", () => {
  bounce();
  put(clone, ".env", "A=1");
  const later = new Date(Date.now() + 5000);
  utimesSync(join(clone, ".env"), later, later);
  expect(bounce().calls).toEqual(["install"]);
  rmSync(join(clone, ".env"));
  expect(bounce().calls).toEqual([]);
  expect(bounce({ stopped: true }).calls).toEqual(["install"]);
  expect(bounce({ args: ["--force"] }).calls).toEqual(["install"]);
});

test("a step that fails stops there, and the next run takes it again", () => {
  bounce();
  publish({ "package-lock.json": "2", "drizzle/1.sql": "1" });
  expect(bounce({ fail: "npm ci" })).toMatchObject({ code: 1, calls: ["npm ci"] });
  expect(bounce({ fail: "npm run backup" })).toMatchObject({ code: 1, calls: ["npm ci", "npm run backup"] });
  expect(bounce({ fail: "install" })).toMatchObject({ code: 1, calls: ["npm run backup", "install"] });
  expect(bounce()).toMatchObject({ code: 0, calls: ["npm run backup", "install"] });
  expect(bounce().calls).toEqual([]);
});

test("it leaves another branch, and work that clashes with the update, alone", () => {
  bounce();
  publish({ "app/a.ts": "2" });
  put(clone, "app/a.ts", "mine");
  expect(bounce()).toMatchObject({ code: 1, calls: [] });
  expect(readFileSync(join(clone, "app/a.ts"), "utf8")).toBe("mine");
  git(clone, "checkout", "-q", "--", "app/a.ts");
  git(clone, "switch", "-qc", "other");
  const r = bounce();
  expect(r).toMatchObject({ code: 1, calls: [] });
  expect(r.out).toContain("other");
});

test("uncommitted app changes are built each time, since no commit describes them", () => {
  bounce();
  put(clone, "app/a.ts", "mine");
  const r = bounce();
  expect(r.calls).toEqual(["install"]);
  expect(r.out).toContain("app/a.ts");
  git(clone, "checkout", "-q", "--", "app/a.ts");
  expect(bounce().calls).toEqual(["install"]);
  expect(bounce().calls).toEqual([]);
});

test("an update to bounce itself applies straight away", () => {
  bounce();
  publish({ "scripts/bounce.sh": '#!/usr/bin/env bash\necho "the new one"\n' });
  expect(bounce().out).toContain("the new one");
});

test("a new library has nothing to back up", () => {
  rmSync(join(clone, "data"), { recursive: true });
  expect(bounce().calls).toEqual(["npm ci", "install"]);
  expect(existsSync(join(clone, "data"))).toBe(false);
});
