import { getDb } from "../db/client.server";

/**
 * Whether the app can open its library, which is also when a database update runs. Asked by the install script,
 * so it needs no login, and it says nothing beyond yes or no.
 */
export function loader() {
  try {
    getDb().$client.prepare("SELECT count(*) FROM work").get();
    return new Response("ok");
  } catch (e) {
    console.error("the library could not be opened:", e);
    return new Response("the library could not be opened", { status: 500 });
  }
}
