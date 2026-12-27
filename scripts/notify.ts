import { ntfyConfig } from "../app/lib/config.server";
import { sendPush } from "../app/lib/ntfy.server";

// `npm run notify`: the daily release check and its phone notifications. `-- --test` sends one message and
// does nothing else, to check the topic. Prints one line per run, which the launchd agent sends to notify.log.
if (process.argv.includes("--test")) {
  const config = ntfyConfig();
  if (!config) {
    console.error("NTFY_TOPIC is not set. See Notifications in README.md.");
    process.exitCode = 1;
  } else {
    try {
      await sendPush(config, { title: "Earmark", message: "Notifications are working." });
      console.log("test notification sent");
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exitCode = 1;
    }
  }
} else {
  // Loaded only here, so --test never opens the library.
  const { getDb } = await import("../app/db/client.server");
  const { runNotify } = await import("../app/lib/notify.server");
  const { getProviders, getScreenSource, getSeriesSource } = await import("../app/providers/index.server");
  const db = getDb();
  const { ok, line } = await runNotify({
    db, providers: getProviders(db), seriesSource: getSeriesSource(db), screenSource: getScreenSource(db), config: ntfyConfig(), now: new Date(),
  });
  if (ok) console.log(line);
  else {
    console.error(line);
    process.exitCode = 1;
  }
}
