import { pacing } from "../app/providers/http.server";

// Import this in a test that makes several provider requests: the pause the app leaves between them is skipped.
pacing.wait = async () => {};
