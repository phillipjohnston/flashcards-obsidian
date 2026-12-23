import { Card } from "src/entities/card";

export const overlapTextField = "Text";
export const overlapExtraField = "Back Extra";
export const overlapSettingsField =
  "Before|After|OnlyContext|RevealAll|InactiveHints";

/**
 * An overlapping cloze note, backed by an existing Anki note type
 * (e.g. "Cloze (Modern Overlapping)"). The note type is not created by this
 * plugin; it must already exist in Anki with the fields above.
 */
export class Overlapcard extends Card {
  public getIdFormat(): string {
    // The ID goes at the end of the title line, so the list stays intact
    return ` ^${this.id}`;
  }
}

/**
 * Keeps the text of an item from ending its cloze early. Anki ends a cloze at
 * the first }}, which is common in LaTeX, and takes what follows a :: as a hint.
 * Outside code a :: is left alone, since it may well be meant as a hint.
 */
export function escapeCloze(html: string): string {
  const code = html.replace(/<code\b[^>]*>.*?<\/code>/gis, (match) =>
    match.replace(/::/g, ":&#58;")
  );
  // An item may contain a cloze of its own
  return /\{\{c\d+::/.test(code)
    ? code
    : code.replace(/(?<=\})\}|\}$/g, "&#125;");
}

const defaultOverlapSpec = ["3", "0", "false", "true", "false"];

/**
 * Normalize an overlap spec into the 5-value string the note type expects.
 * Accepts partial specs ("2" or "2,1"); missing positions fall back to `base`.
 * Tokens other than the 5 positional values (e.g. "ask-all") are ignored here.
 */
export function normalizeOverlapSpec(
  spec: string | undefined,
  base: string = defaultOverlapSpec.join(",")
): string {
  const baseParts = base.split(",").map((s) => s.trim());
  const result = defaultOverlapSpec.map((d, i) =>
    baseParts[i] !== undefined && baseParts[i] !== "" ? baseParts[i] : d
  );
  if (!spec) return result.join(",");

  const parts = String(spec)
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => s !== "" && !/^(no-?)?ask-?all$/i.test(s));
  parts.slice(0, 5).forEach((p, i) => {
    const valid = i < 2 ? /^\d+$/.test(p) : /^(true|false)$/i.test(p);
    if (valid) result[i] = p.toLowerCase();
  });
  return result.join(",");
}

/**
 * Resolve the ask-all flag from a spec: `ask-all` turns it on, `no-ask-all`
 * turns it off, otherwise `fallback` is returned.
 */
export function specAskAll(
  spec: string | undefined,
  fallback: boolean
): boolean {
  if (!spec) return fallback;
  const s = String(spec);
  if (/(^|[,\s])no-?ask-?all($|[,\s])/i.test(s)) return false;
  if (/(^|[,\s])ask-?all($|[,\s])/i.test(s)) return true;
  return fallback;
}
