import { File } from "expo-file-system";
import { fileNameFromUri, isIncomingFileUri, looksLikeGpx } from "./incomingGpxHelpers.ts";

export { fileNameFromUri, isIncomingFileUri, looksLikeGpx };

export async function readIncomingGpx(url: string): Promise<{ name: string; text: string } | null> {
  if (!isIncomingFileUri(url)) return null;
  const text = await new File(url).text();
  if (!looksLikeGpx(text)) {
    throw new Error("The opened file does not look like a GPX route.");
  }
  return { name: fileNameFromUri(url), text };
}
