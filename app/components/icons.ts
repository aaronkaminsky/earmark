import { BookOpen, Clapperboard, Mic, Tv, type LucideIcon } from "lucide-react";

export const MEDIA_TYPE_ICONS: Record<string, LucideIcon> = {
  book: BookOpen,
  movie: Clapperboard,
  tv: Tv,
  podcast: Mic,
};

export function mediaTypeIcon(mediaType: string): LucideIcon {
  return MEDIA_TYPE_ICONS[mediaType] ?? BookOpen;
}
