import { useState } from "react";
import { cn } from "../lib/cn";
import { mediaTypeIcon } from "./icons";

const SIZE_STYLES = {
  sm: "h-14 w-10",
  lg: "h-48 w-32",
  page: "aspect-[2/3] w-28 md:w-full",
};

const ICON_SIZE_STYLES = {
  sm: "h-5 w-5",
  lg: "h-10 w-10",
  page: "h-10 w-10",
};

export function CoverThumb({
  coverUrl,
  mediaType,
  size = "sm",
  className,
}: {
  coverUrl: string | null | undefined;
  mediaType: string;
  size?: "sm" | "lg" | "page";
  className?: string;
}) {
  const Icon = mediaTypeIcon(mediaType);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = coverUrl && coverUrl !== failedUrl;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-gray-100 shadow-sm",
        "outline outline-1 -outline-offset-1 outline-black/10 dark:bg-gray-800 dark:outline-white/10",
        SIZE_STYLES[size],
        className,
      )}
    >
      {showImage ? (
        <img
          src={coverUrl}
          alt=""
          loading={size === "sm" ? "lazy" : undefined}
          className="h-full w-full object-cover"
          onError={() => setFailedUrl(coverUrl)}
        />
      ) : (
        <Icon className={cn(ICON_SIZE_STYLES[size], "text-gray-400")} aria-hidden="true" />
      )}
    </div>
  );
}
