import { rmSync } from "node:fs";

export default function () {
  rmSync("data/e2e.db", { force: true });
  rmSync("data/e2e.db-wal", { force: true });
  rmSync("data/e2e.db-shm", { force: true });
}
