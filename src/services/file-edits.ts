/** A change to a file, as an offset in the text that was read. */
export interface FileEdit {
  offset: number;
  remove: number;
  insert: string;
}

/**
 * Applies edits to a file that may have changed since they were made, because
 * a sync can take a while and the note can be edited in the meantime.
 *
 * Edits in the unchanged text before and after the first and last difference
 * move along with it. The others are returned rather than put in a wrong place.
 */
export function applyEdits<T extends FileEdit>(
  original: string,
  current: string,
  edits: T[]
): { text: string; failed: T[] } {
  const shorter = Math.min(original.length, current.length);
  let prefix = 0;
  while (prefix < shorter && original[prefix] === current[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    original[original.length - 1 - suffix] ===
      current[current.length - 1 - suffix]
  ) {
    suffix++;
  }

  // The new offset, if the characters around the edit are still the same
  const locate = ({ offset, remove }: FileEdit): number | undefined => {
    const end = offset + remove;
    const atLineStart = remove === 0 && original[offset - 1] === "\n";
    if (end < prefix || (end === prefix && atLineStart)) return offset;
    if (original === current) return offset;
    if (offset > original.length - suffix) {
      return offset + current.length - original.length;
    }
    return undefined;
  };

  const failed: T[] = [];
  const located: { edit: T; offset: number }[] = [];
  for (const edit of edits) {
    const offset = locate(edit);
    if (offset === undefined) failed.push(edit);
    else located.push({ edit, offset });
  }

  // Bottom-up, so that earlier offsets stay valid. The sort is stable, so
  // reversing first keeps edits with the same offset in order.
  let text = current;
  located.reverse().sort((a, b) => b.offset - a.offset);
  for (const { edit, offset } of located) {
    text =
      text.slice(0, offset) + edit.insert + text.slice(offset + edit.remove);
  }
  return { text, failed };
}
