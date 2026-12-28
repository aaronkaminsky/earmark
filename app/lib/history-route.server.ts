import { data, redirect } from "react-router";
import { getDb } from "../db/client.server";
import { getScreenSource } from "../providers/index.server";
import type { ScreenHit } from "../providers/types";
import { SERVICES, type Service } from "./history";
import { isHistoryMatchRunning, maybeStartHistoryMatch } from "./history-match.server";
import { choose, findHits, matchRow, reviewPage, tick } from "./history-page.server";
import { addRows, leaveOut, parseItems, putBack, stageHistory } from "./history.server";

/** What a review page shows. The route checks the login first. */
export function historyData(service: Service, request: Request) {
  const db = getDb();
  const source = getScreenSource(db);
  maybeStartHistoryMatch(db, source);
  return { ...reviewPage(db, service, new URL(request.url)), configured: !!source, running: isHistoryMatchRunning() };
}

const MAX_BYTES = 8 * 1024 * 1024;

/** What a review page does. The route checks the login first. */
export async function historyAction(service: Service, request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return data({ error: "That is more viewing than can be loaded at once." }, { status: 413 });
  const db = getDb();
  const form = await request.formData();
  const intent = form.get("intent");
  const idsOf = (name: string) => form.getAll(name).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const answer = <T extends { ok: true } | { hits: ScreenHit[] }>(r: T | { error: string }) => ("error" in r ? data({ error: r.error }, { status: 400 }) : r);
  if (intent === "load") {
    const items = parseItems(String(form.get("items") ?? ""));
    if (!items) return data({ error: "That didn't arrive whole. Choose the file again." }, { status: 400 });
    stageHistory(db, service, items);
    return redirect(SERVICES[service].path);
  }
  if (intent === "tick") return answer(tick(db, service, idsOf("id"), form.get("on") === "1"));
  if (intent === "choose") return answer(choose(db, service, form));
  if (intent === "match") return answer(await matchRow(db, service, getScreenSource(db), form));
  if (intent === "find") return answer(await findHits(getScreenSource(db), String(form.get("q") ?? "")));
  if (intent === "add") {
    addRows(db, service, idsOf("ticked"));
    return { ok: true as const };
  }
  if (intent === "leave") {
    const ticked = new Set(idsOf("ticked"));
    leaveOut(db, service, idsOf("shown").filter((id) => !ticked.has(id)));
    return { ok: true as const };
  }
  if (intent === "put_back") {
    putBack(db, service, Number(form.get("id")));
    return { ok: true as const };
  }
  throw new Response("bad intent", { status: 400 });
}
