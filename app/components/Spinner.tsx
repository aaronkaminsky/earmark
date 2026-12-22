import { LoaderCircle } from "lucide-react";

/** A spinning indicator that stays still for people who prefer reduced motion. */
export function Spinner({ label, className = "" }: { label: string; className?: string }) {
  return (
    <span role="status" aria-label={label} className="inline-flex">
      <LoaderCircle className={`h-6 w-6 motion-safe:animate-spin ${className}`} aria-hidden="true" />
    </span>
  );
}
