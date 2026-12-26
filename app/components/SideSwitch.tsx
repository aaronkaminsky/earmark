import { Form, useLocation, useNavigation } from "react-router";
import { cn } from "../lib/cn";
import { SIDE_LABEL, SIDES, type Elsewhere, type Side } from "../lib/side";
import { TEXT_BUTTON } from "../lib/ui";

/** The page to come back to. Add picks its own form by the side, so it starts over. */
export function useReturnTo(): string {
  const { pathname, search } = useLocation();
  return pathname === "/add" ? pathname : pathname + search;
}

/** Books, Movies & TV, or Both, for every page at once. */
export function SideSwitch({ side, className }: { side: Side; className?: string }) {
  const returnTo = useReturnTo();
  const navigation = useNavigation();
  const pending = navigation.formAction === "/side" ? navigation.formData?.get("side") : null;
  return (
    <Form method="post" action="/side" replace preventScrollReset aria-label="Show" className={cn("flex rounded-lg border border-gray-200 bg-white p-0.5 text-[11px] dark:border-gray-700 dark:bg-gray-950", className)}>
      <input type="hidden" name="returnTo" value={returnTo} />
      {SIDES.map((s) => {
        const on = (pending ?? side) === s;
        return (
          <button
            key={s} type="submit" name="side" value={s} aria-pressed={on}
            className={cn("min-h-9 flex-auto whitespace-nowrap rounded-md px-1.5 md:min-h-7 md:px-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-600",
              on ? "bg-gray-900 font-medium text-white dark:bg-gray-100 dark:text-gray-900" : "text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-gray-50")}
          >
            {SIDE_LABEL[s]}
          </button>
        );
      })}
    </Form>
  );
}

export const elsewhereText = (e: Elsewhere) => (e.side === "both" ? `${e.count} only in Both` : `${e.count} in ${SIDE_LABEL[e.side]}`);

/** Under a list the switch has left empty: what the other side has, and a way there. */
export function ElsewhereNote({ elsewhere, className }: { elsewhere: Elsewhere | null; className?: string }) {
  const returnTo = useReturnTo();
  if (!elsewhere) return null;
  return (
    <Form method="post" action="/side" replace className={cn("text-sm text-gray-600 dark:text-gray-300", className)}>
      <input type="hidden" name="returnTo" value={returnTo} />
      {elsewhereText(elsewhere)}.{" "}
      <button type="submit" name="side" value={elsewhere.side} className={TEXT_BUTTON}>Show {SIDE_LABEL[elsewhere.side]}</button>
    </Form>
  );
}
