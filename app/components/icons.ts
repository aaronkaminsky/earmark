import { BookImage, BookOpen, Clapperboard, Mic, Shapes, Tv, type LucideIcon } from "lucide-react";

export const MEDIA_TYPE_ICONS: Record<string, LucideIcon> = {
  book: BookOpen,
  graphic_novel: BookImage,
  movie: Clapperboard,
  tv: Tv,
  podcast: Mic,
  mixed: Shapes,
};

export function mediaTypeIcon(mediaType: string): LucideIcon {
  return MEDIA_TYPE_ICONS[mediaType] ?? BookOpen;
}
