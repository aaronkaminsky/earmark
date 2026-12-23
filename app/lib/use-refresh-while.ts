import { useEffect } from "react";
import { useRevalidator } from "react-router";

const REFRESH_MS = 2000;

/** Reloads the page's data every two seconds while something it shows is being looked up. */
export function useRefreshWhile(looking: boolean): void {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!looking) return;
    const t = setInterval(() => void revalidate(), REFRESH_MS);
    return () => clearInterval(t);
  }, [looking, revalidate]);
}
