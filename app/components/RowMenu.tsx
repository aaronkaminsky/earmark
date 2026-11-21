import { useEffect, type ReactNode } from "react";

const OPEN_MENUS = "details[data-row-menu][open]";

const PLACEMENT_STYLES = {
  "below-right": "right-0 mt-1",
  "above-left": "bottom-full left-0 mb-1",
} as const;

export function RowMenu({
  label,
  children,
  placement = "below-right",
}: {
  label: string;
  children: ReactNode;
  placement?: keyof typeof PLACEMENT_STYLES;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      document.querySelectorAll<HTMLDetailsElement>(OPEN_MENUS).forEach((d) => {
        if (d.contains(document.activeElement)) d.querySelector<HTMLElement>("summary")?.focus();
        d.open = false;
      });
    };
    const onPointer = (e: PointerEvent) => {
      document.querySelectorAll<HTMLDetailsElement>(OPEN_MENUS).forEach((d) => {
        if (!(e.target instanceof Node) || !d.contains(e.target)) d.open = false;
      });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, []);
  return (
    <details data-row-menu className="relative">
      <summary
        aria-label={label}
        onClick={(e) => {
          const own = e.currentTarget.parentElement;
          document.querySelectorAll<HTMLDetailsElement>(OPEN_MENUS).forEach((d) => { if (d !== own) d.open = false; });
        }}
        className="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800 [&::-webkit-details-marker]:hidden"
      >
        ⋯
      </summary>
      <div
        onSubmit={(e) => { e.currentTarget.closest("details")!.open = false; }}
        onClick={(e) => {
          // A layout's menu outlives navigation, so picking a link (or the Export download) must close it.
          if (e.target instanceof Element && e.target.closest("a[href]")) e.currentTarget.closest("details")!.open = false;
        }}
        className={`absolute ${PLACEMENT_STYLES[placement]} z-10 w-max max-w-xs space-y-2 rounded-md border border-gray-200 bg-white p-2 text-sm shadow-lg dark:border-gray-700 dark:bg-gray-900`}
      >
        {children}
      </div>
    </details>
  );
}
