export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/** The tags that are not in another list. Anki ignores the case of tags. */
export function missingTags(tags: string[], from: string[]): string[] {
  const present = new Set(from.map((tag) => tag.toLowerCase()));
  return tags.filter((tag) => !present.has(tag.toLowerCase()));
}

/** Tags that Anki sets itself: on cards that keep being failed, and by "Mark Note". */
const ankiTags = ["leech", "marked"];

/** The tags to remove from a note in Anki because its card does not have them. */
export function obsoleteTags(noteTags: string[], cardTags: string[]): string[] {
  return missingTags(noteTags, cardTags).filter(
    (tag) => !ankiTags.includes(tag.toLowerCase())
  );
}

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export function escapeMarkdown(str: string): string {
  return str
    .replace(/[\\()[\]_*]/g, "\\$&")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeRegExp(str: string) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); // $& means the whole matched string
}

export function unescapeRegExp(str: string) {
  return str.replace(/\\([.*+?^${}()|[\]\\])/g, "$1");
}

export function substituteSep(str: string): string {
  return str.replace(/\//g, "__");
}

/** decodeURIComponent for file names, which may contain a literal % */
export function decodeFileName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
