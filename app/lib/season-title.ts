/** "Harbor Lights: Season 3" as "Season 3" on the page of its own show, whose name may carry a year to tell it apart. */
export function shortSeasonTitle(title: string, seriesName: string): string {
  const prefix = `${seriesName.replace(/ \([^)]*\)$/, "")}: `;
  return title.startsWith(prefix) && /^Season \d+$/.test(title.slice(prefix.length)) ? title.slice(prefix.length) : title;
}
