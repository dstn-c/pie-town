/** Pure helpers for parsing incoming OS "Open With / Share GPX" URIs. */

export function isIncomingFileUri(url: string | null | undefined): url is string {
  if (!url) return false;
  return url.startsWith("file://") || url.startsWith("content://");
}

export function fileNameFromUri(url: string): string {
  const clean = url.split("?")[0].split("#")[0];
  const last = clean.split("/").pop() ?? "";
  try {
    const decoded = decodeURIComponent(last).trim();
    if (decoded && !/^\d+$/.test(decoded)) {
      return decoded.toLowerCase().endsWith(".gpx") ? decoded : `${decoded}.gpx`;
    }
  } catch {
    // fall back to default name
  }
  return "shared-route.gpx";
}

export function looksLikeGpx(text: string): boolean {
  return /<gpx\b/i.test(text);
}
