import { ChevronDown, ChevronUp } from "lucide-react";
import { Link, useSearchParams } from "react-router";

export function SortLink({ col, label, basePath }: { col: string; label: string; basePath: string }) {
  const [sp] = useSearchParams();
  const isActive = sp.get("sort") === col;
  const currentDir = sp.get("dir") !== "desc" ? "asc" : "desc";
  const nextDir = isActive && currentDir === "asc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", nextDir);
  return (
    <Link to={`${basePath}?${next}`} className="inline-flex items-center gap-1 hover:text-orange-600 dark:hover:text-orange-400">
      {label}
      {isActive && currentDir === "asc" ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {isActive && currentDir === "desc" ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : null}
    </Link>
  );
}
