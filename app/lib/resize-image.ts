export type Resized = { blob: Blob; width: number; height: number };

/**
 * Browser-only: scales an image so its long edge is at most `maxEdge` and encodes it as JPEG.
 * Used by the scan page (shelf photos) and the book page (covers).
 */
export async function resizeToJpeg(file: File, maxEdge: number, quality: number): Promise<Resized> {
  // from-image so a phone's EXIF rotation is baked in — a sideways shelf reads badly.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("this browser could not prepare the photo");
  // JPEG has no transparency; without a fill, a PNG's clear areas encode as black.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", quality),
  );
  if (!blob) throw new Error("this browser could not encode the photo");
  return { blob, width, height };
}
