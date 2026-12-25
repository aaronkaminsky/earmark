/** What a page's `meta` returns: its own name first, since a browser tab or a history list cuts off the end. */
export const pageTitle = (name: string) => [{ title: `${name} · Earmark` }];
