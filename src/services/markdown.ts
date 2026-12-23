/** Start and end offsets in a file; the end is exclusive. */
export interface Range {
  start: number;
  end: number;
}

export const inRanges = (ranges: Range[], offset: number) =>
  ranges.some(({ start, end }) => start <= offset && offset < end);

export function frontmatterLength(file: string): number {
  const match = file.match(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?=\n|$)/);
  return match ? match[0].length : 0;
}

/**
 * The fenced code blocks of a file, including the fence lines. An opening
 * fence that is never closed is ignored rather than hiding the rest of the file.
 */
export function fencedCodeRanges(file: string): Range[] {
  const ranges: Range[] = [];
  let open: { start: number; fence: string } | undefined;
  let offset = 0;

  for (const line of file.split("\n")) {
    const end = offset + line.length;
    const match = line.match(/^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})(.*)$/);
    if (match) {
      const [, fence, rest] = match;
      if (!open) {
        if (!(fence[0] === "`" && rest.includes("`"))) {
          open = { start: offset, fence };
        }
      } else if (
        fence[0] === open.fence[0] &&
        fence.length >= open.fence.length &&
        !rest.trim()
      ) {
        ranges.push({ start: open.start, end });
        open = undefined;
      }
    }
    offset = end + 1;
  }

  return ranges;
}

/** Replaces ranges with blank lines, so that offsets stay the same. */
export function blankOut(file: string, ranges: Range[]): string {
  for (const { start, end } of ranges) {
    file = file.slice(0, start) + "\n".repeat(end - start) + file.slice(end);
  }
  return file;
}

/** Applies a function to the text of a card, leaving out all code. */
export function mapOutsideCode(
  text: string,
  fn: (text: string) => string
): string {
  const code = fencedCodeRanges(text);
  for (const match of text.matchAll(
    /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g
  )) {
    const start = match.index;
    if (!inRanges(code, start)) {
      code.push({ start, end: start + match[0].length });
    }
  }
  code.sort((a, b) => a.start - b.start);

  let result = "";
  let offset = 0;
  for (const { start, end } of code) {
    result += fn(text.slice(offset, start)) + text.slice(start, end);
    offset = end;
  }
  return result + fn(text.slice(offset));
}
