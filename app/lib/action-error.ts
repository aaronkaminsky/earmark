/** A refusal the app expects, with the status and the words to answer with. Any other error is a fault, and is logged as one. */
export class ActionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ActionError";
  }
}

export const notFound = (what: string) => new ActionError(`${what} not found`, 404);

/** For a route's catch: an expected refusal becomes its response; anything else goes on to the server's error log. */
export function throwAsResponse(e: unknown): never {
  if (e instanceof ActionError) throw new Response(e.message, { status: e.status });
  throw e;
}
