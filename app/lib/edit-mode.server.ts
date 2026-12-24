import { createCookie } from "react-router";

/** Only book pages read it. Every page opened while editing starts the 30 minutes again. */
const editing = createCookie("editing", { path: "/works", httpOnly: true, sameSite: "lax", maxAge: 30 * 60 });

/**
 * Whether a book page opens in its Edit view: `?edit=1`, or a visit to one in the last half hour, until `?edit=0`.
 * `setCookie` goes on the response whenever there is something to remember or forget.
 */
export async function editMode(request: Request): Promise<{ editing: boolean; done: boolean; setCookie: string | null }> {
  const asked = new URL(request.url).searchParams.get("edit");
  if (asked === "0") return { editing: false, done: true, setCookie: await editing.serialize("", { maxAge: 0 }) };
  const on = asked === "1" || (await editing.parse(request.headers.get("Cookie"))) === "1";
  return { editing: on, done: false, setCookie: on ? await editing.serialize("1") : null };
}
