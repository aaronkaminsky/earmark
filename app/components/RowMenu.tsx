import { useEffect, type ReactNode } from "react";

const OPEN_MENUS = "details[data-row-menu][open]";

export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  useEffect(() => {
    const onToggle = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLDetailsElement) || !target.matches("details[data-row-menu]") || !target.open) return;
      document.querySelectorAll<HTMLDetailsElement>(OPEN_MENUS).forEach((d) => { if (d !== target) d.open = false; });
    };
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
    document.addEventListener("toggle", onToggle, true);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("toggle", onToggle, true);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, []);
  return (
    <details data-row-menu className="relative">
      <summary
        aria-label={label}
        className="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800 [&::-webkit-details-marker]:hidden"
      >
        ⋯
      </summary>
      <div className="absolute right-0 z-10 mt-1 w-max max-w-xs space-y-2 rounded-md border border-gray-200 bg-white p-2 text-sm shadow-lg dark:border-gray-700 dark:bg-gray-900">
        {children}
      </div>
    </details>
  );
}
