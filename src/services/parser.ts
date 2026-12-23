import { ISettings } from "src/settings";
import * as showdown from "showdown";
import { Regex } from "src/regex";
import { Flashcard } from "../entities/flashcard";
import { Inlinecard } from "src/entities/inlinecard";
import { Spacedcard } from "src/entities/spacedcard";
import {
  Overlapcard,
  escapeCloze,
  normalizeOverlapSpec,
  overlapExtraField,
  overlapSettingsField,
  overlapTextField,
  specAskAll,
} from "src/entities/overlapcard";
import {
  decodeFileName,
  escapeMarkdown,
  substituteSep,
  unescapeRegExp,
} from "src/utils";
import { Card, CardContent } from "src/entities/card";
import {
  blankOut,
  fencedCodeRanges,
  frontmatterLength,
  inRanges,
  mapOutsideCode,
  Range,
} from "src/services/markdown";

// Stand in for a # and for the line break of a blank line inside fenced code
const maskedHash = "\uFDD0";
const maskedBlankLine = "\uFDD1";

/** An Anki ID in the file whose card was deleted. */
export interface OrphanId {
  id: number;
  offset: number;
  length: number;
}

/** The note being parsed, and what its cards have in common. */
interface ParsedNote {
  /**
   * The file as searched for cards, with the same offsets as the real one:
   * - The frontmatter is blank, so that it is not part of a question.
   * - Each # in fenced code is masked, so that code cannot contain a card.
   * - Blank lines in fenced code are masked, so that they do not end a card.
   */
  file: string;
  fences: Range[];
  /** The answers of basic cards and the items of overlapping cloze cards. */
  bodies: Range[];
  /** The tagged lines of basic cards. */
  questions: Range[];
  /** The tagged lines of spaced and overlapping cloze cards. */
  titles: Range[];
  headings: RegExpMatchArray[];
  deck: string;
  vault: string;
  /** The link back to the note, or an empty string without source support. */
  source: string;
  globalTags: string[];
}

export class Parser {
  private regex: Regex;
  private settings: ISettings;
  private htmlConverter;

  constructor(regex: Regex, settings: ISettings) {
    this.regex = regex;
    this.settings = settings;
    this.htmlConverter = new showdown.Converter();
    this.htmlConverter.setOption("simplifiedAutoLink", true);
    this.htmlConverter.setOption("tables", true);
    this.htmlConverter.setOption("tasks", true);
    this.htmlConverter.setOption("strikethrough", true);
    this.htmlConverter.setOption("ghCodeBlocks", true);
    this.htmlConverter.setOption("requireSpaceBeforeHeadingText", true);
    this.htmlConverter.setOption("simpleLineBreaks", true);
  }

  public generateFlashcards(
    file: string,
    deck: string,
    vault: string,
    noteName: string,
    globalTags: string[] = [],
    overlapSpec: string = undefined
  ): Card[] {
    const fences = fencedCodeRanges(file);
    file = blankOut(file, [{ start: 0, end: frontmatterLength(file) }]);
    for (const { start, end } of fences) {
      const code = file
        .slice(start, end)
        .replace(/#/g, maskedHash)
        .replace(/(?<=\n)\n/g, maskedBlankLine);
      file = file.slice(0, start) + code + file.slice(end);
    }

    const note: ParsedNote = {
      file,
      fences,
      bodies: [],
      questions: [],
      titles: [],
      deck,
      vault,
      // https://regex101.com/r/agSp9X/4
      headings: this.settings.contextAwareMode
        ? [...file.matchAll(this.regex.headingsRegex)]
        : [],
      source: this.settings.sourceSupport
        ? this.substituteObsidianLinks(`[[${noteName}]]`, vault)
        : "",
      globalTags,
    };

    // In this order, because each kind leaves out what is part of an earlier one
    const overlapCards = this.generateOverlapCards(note, overlapSpec);
    const withoutOverlaps = {
      ...note,
      file: blankOut(file, [...note.titles, ...note.bodies]),
    };
    const cards: Card[] = [
      ...overlapCards,
      ...this.generateCardsWithTag(withoutOverlaps),
      ...this.generateSpacedCards(withoutOverlaps),
      ...this.generateInlineCards(note),
    ];
    cards.sort((a, b) => a.endOffset - b.endOffset);

    const defaultAnkiTag = this.settings.defaultAnkiTag;
    if (defaultAnkiTag) {
      for (const card of cards) {
        card.tags.push(defaultAnkiTag);
      }
    }

    return cards;
  }

  /**
   * Gives back the ancestor headings of a line.
   * @param headings The list of all the headings available in a file.
   * @param line The line whose ancestors need to be calculated.
   * @param headingLevel The level of the first ancestor heading, i.e. the number of #.
   */
  private getContext(
    headings: RegExpMatchArray[],
    index: number,
    headingLevel: number
  ): string[] {
    const context: string[] = [];
    let currentIndex: number = index;
    let goalLevel = 6;

    let i = headings.length - 1;
    // Get the level of the first heading before the index (i.e. above the current line)
    if (headingLevel !== -1) {
      // This is the case of a #flashcard in a heading
      goalLevel = headingLevel - 1;
    } else {
      // Find first heading and its level
      // This is the case of a #flashcard in a paragraph
      for (i; i >= 0; i--) {
        if (headings[i].index < currentIndex) {
          currentIndex = headings[i].index;
          goalLevel = headings[i][1].length - 1;

          context.unshift(headings[i][2].trim());
          break;
        }
      }
    }

    // Search for the other headings
    for (i; i >= 0; i--) {
      const currentLevel = headings[i][1].length;
      if (currentLevel == goalLevel && headings[i].index < currentIndex) {
        currentIndex = headings[i].index;
        goalLevel = currentLevel - 1;

        context.unshift(headings[i][2].trim());
      }
    }

    return context;
  }

  private findMatches(file: string, regex: RegExp): RegExpMatchArray[] {
    return Array.from(file.matchAll(regex), (match) => {
      match.forEach((group, i) => {
        match[i] = group
          ?.split(maskedHash)
          .join("#")
          .split(maskedBlankLine)
          .join("\n");
      });
      return match;
    });
  }

  /**
   * Whether a match is only text inside another card. It would otherwise become
   * a card of its own that shares an ID with the enclosing card.
   *
   * Earlier versions did sync such text as a separate card. That shows as an ID
   * on the match's own line, or as two IDs in a row. Those are still returned,
   * so that the sync sees two cards with one ID and leaves the ID alone.
   */
  private isPartOfAnotherCard(
    { file, bodies, questions, titles }: ParsedNote,
    match: RegExpMatchArray,
    offset: number
  ): boolean {
    const hasId = /\^\d{13}$/.test(match[0]);
    const after = file.slice(match.index + match[0].length);
    if (hasId && /^[ \t]*\n\^\d{13}/.test(after)) return false;

    return (
      // An ID at the end of a title belongs to the title
      inRanges(titles, offset) ||
      (inRanges(bodies, offset) && !/\S[ \t]+\^\d{13}$/.test(match[0])) ||
      // "Q :: A #card" may be meant as an inline card, "What is a::b? #card" not
      (inRanges(questions, offset) && !hasId && !this.hasSpacedSeparator(match))
    );
  }

  /** The line with the tag of a basic or spaced card, without what follows. */
  private taggedLine(match: RegExpMatchArray): Range {
    const [, marks, question, tag, moreTags] = match;
    const beforeTag = marks + question;
    return {
      start: match.index + beforeTag.lastIndexOf("\n") + 1,
      end: match.index + (beforeTag + tag + moreTags).length,
    };
  }

  private hasSpacedSeparator({ 0: text, 3: separator }: RegExpMatchArray) {
    const start = text.indexOf(separator);
    return /\s/.test(text[start - 1] + text[start + separator.length]);
  }

  /** The question, below its ancestor headings in context-aware mode. */
  private withContext(
    { headings }: ParsedNote,
    index: number,
    headingLevel: number,
    question: string
  ): string {
    if (!this.settings.contextAwareMode) return question;
    // index - 1 because otherwise the context would include the question itself
    return [
      ...this.getContext(headings, index - 1, headingLevel),
      question,
    ].join(this.settings.contextSeparator);
  }

  /**
   * Builds a card from a match whose first two groups are the heading marks and
   * the question.
   * @param sides The names of the Anki fields for the question and the answer.
   */
  private cardContent(
    note: ParsedNote,
    match: RegExpMatchArray,
    sides: [string, string?],
    answer: string,
    { reversed, tags, id }: { reversed: boolean; tags: string; id: string }
  ): CardContent {
    const initialContent = match[2].trim();
    const question = this.withContext(
      note,
      match.index,
      match[1]?.trim().length || -1,
      initialContent
    );
    const texts = sides.length === 2 ? [question, answer.trim()] : [question];

    const fields: Record<string, string> = {};
    texts.forEach((text, i) => {
      fields[sides[i]] = this.parseLine(text, note.vault);
    });
    const containsCode = this.containsCode(Object.values(fields));
    if (note.source) {
      fields["Source"] = note.source;
    }

    return {
      id: id ? Number(id) : -1,
      deckName: note.deck,
      initialContent,
      fields,
      reversed,
      endOffset: match.index + match[0].length,
      tags: this.parseTags(tags, note.globalTags),
      inserted: !!id,
      mediaNames: texts.flatMap((text) => this.getMediaLinks(text)),
      containsCode,
    };
  }

  private generateSpacedCards(note: ParsedNote): Spacedcard[] {
    return this.findMatches(note.file, this.regex.cardsSpacedStyle)
      .filter((match) => {
        const tagOffset = match.index + match[1].length + match[2].length;
        return !this.isPartOfAnotherCard(note, match, tagOffset);
      })
      .map((match) => {
        note.titles.push(this.taggedLine(match));
        return new Spacedcard(
          this.cardContent(note, match, ["Prompt"], "", {
            reversed: false,
            tags: match[4],
            id: match[5],
          })
        );
      });
  }

  private generateInlineCards(note: ParsedNote): Inlinecard[] {
    return this.findMatches(note.file, this.regex.cardsInlineStyle)
      .filter(
        (match) =>
          !/^(cards-deck|tags)/i.test(match[2]) &&
          !inRanges(note.fences, match.index) &&
          !this.isPartOfAnotherCard(note, match, match.index)
      )
      .map(
        (match) =>
          new Inlinecard(
            this.cardContent(note, match, ["Front", "Back"], match[4], {
              reversed:
                match[3] ===
                unescapeRegExp(this.settings.inlineSeparatorReverse),
              tags: match[5],
              id: match[6],
            })
          )
      );
  }

  private generateCardsWithTag(note: ParsedNote): Flashcard[] {
    return this.findMatches(note.file, this.regex.flashscardsWithTag).map(
      (match) => {
        const question = this.taggedLine(match);
        note.questions.push(question);
        note.bodies.push({
          start: question.end,
          end: match.index + match[0].length,
        });

        return new Flashcard(
          this.cardContent(note, match, ["Front", "Back"], match[5], {
            reversed: /[/-]reverse$/i.test(match[3]),
            tags: match[4],
            id: match[6],
          })
        );
      }
    );
  }

  /**
   * Overlapping cloze notes: a title line tagged #<tag>/overlap followed by a
   * list or by plain lines (up to the next blank line). Each list item or
   * line becomes one cloze ({{c1::...}}, {{c2::...}}, ...).
   * The overlap settings come from (lowest to highest priority): plugin
   * settings, the `cards-overlap` frontmatter field, and an inline
   * `%%overlap: before,after,onlyContext,revealAll,inactiveHints%%` comment.
   * Partial specs are allowed ("2" or "2,1"). A {{c99::ask-all}} cloze is
   * appended when the overlapAskAll setting is on; `ask-all` / `no-ask-all`
   * in either spec overrides it (card beats note beats setting).
   */
  private generateOverlapCards(
    note: ParsedNote,
    noteSpec: string | undefined
  ): Overlapcard[] {
    const { file, vault, bodies, titles } = note;
    const cards: Overlapcard[] = [];
    const matches = this.findMatches(file, this.regex.cardsOverlapStyle);
    const baseSpec = normalizeOverlapSpec(
      noteSpec,
      normalizeOverlapSpec(this.settings.overlapDefaults)
    );

    for (const match of matches) {
      const prefix = match[1] ?? "";
      const headerIndent = prefix
        .match(/^[ \t]*/)[0]
        .replace(/\t/g, "    ").length;
      const headerIsListItem = /[-+*]|\d+[.)]/.test(prefix.trim());
      const headingLevel = /^#+$/.test(prefix.trim())
        ? prefix.trim().length
        : -1;

      // Collect items, up to the first blank line.
      // List mode (first line is a list item): one cloze per list item; when
      //   the title is itself a list item, items must be nested beneath it,
      //   so stop at the first sibling/outdent or non-list line.
      // Plain mode (e.g. a poem): one cloze per line; stop at a block ID
      //   line or at a sibling list item of a list-item title.
      const listItem = /^([ \t]*)(\d+[.)]|[-+*])[ \t]+(.*)$/;
      const indentOf = (s: string) =>
        s.match(/^[ \t]*/)[0].replace(/\t/g, "    ").length;
      const itemLines = match[7].replace(/\n$/, "").split("\n");
      const itemsStart = match.index + match[0].indexOf("\n") + 1;
      let end = itemsStart;
      const listMode = itemLines.length > 0 && listItem.test(itemLines[0]);
      const items: { text: string; ordered: boolean }[] = [];
      for (const line of itemLines) {
        if (!line.trim()) {
          end += line.length + 1;
          continue;
        }
        const m = line.match(listItem);
        if (listMode) {
          if (!m) break;
          if (headerIsListItem && indentOf(m[1]) <= headerIndent) break;
          items.push({ text: m[3].trim(), ordered: /\d/.test(m[2]) });
        } else {
          if (/^\s*\^\d{13}\s*$/.test(line)) break;
          if (m && headerIsListItem && indentOf(m[1]) <= headerIndent) break;
          items.push({ text: line.trim(), ordered: false });
        }
        end += line.length + 1;
      }
      if (items.length === 0) continue;
      titles.push({ start: match.index, end: itemsStart });
      bodies.push({ start: itemsStart, end: Math.min(end, file.length) });

      const originalTitle = match[2].trim();
      const title = this.withContext(
        note,
        match.index,
        headingLevel,
        originalTitle
      );

      const medias = [title, ...items.map((item) => item.text)].flatMap(
        (text) => this.getMediaLinks(text)
      );
      const lines: string[] = [`<b>${this.parseInline(title, vault)}</b>`];
      items.forEach((item, i) => {
        const prefixNum = item.ordered ? `${i + 1}. ` : "";
        lines.push(
          `${prefixNum}{{c${i + 1}::${escapeCloze(this.parseInline(item.text, vault))}}}`
        );
      });
      const inlineSpec = match[4];
      const askAll = specAskAll(
        inlineSpec,
        specAskAll(noteSpec, this.settings.overlapAskAll ?? true)
      );
      if (askAll) {
        lines.push("{{c99::ask-all}}");
      }

      const fields: Record<string, string> = {
        [overlapTextField]: lines.join("<br>"),
        [overlapExtraField]: note.source,
        [overlapSettingsField]: normalizeOverlapSpec(inlineSpec, baseSpec),
      };

      const tags: string[] = this.parseTags(match[3], note.globalTags);
      const id: number = match[6] ? Number(match[6]) : -1;
      const inserted = !!match[6];
      const endOffset =
        match.index + match[0].indexOf("\n") - this.headerTail(match);

      cards.push(
        new Overlapcard(
          {
            id,
            deckName: note.deck,
            initialContent: originalTitle,
            fields,
            reversed: false,
            endOffset,
            tags,
            inserted,
            mediaNames: medias,
            containsCode: false,
          },
          this.settings.overlapModelName
        )
      );
    }

    return cards;
  }

  /** Length of the header line after the ID insertion point (ID + trailing spaces). */
  private headerTail(match: RegExpMatchArray): number {
    const header = match[0].substring(0, match[0].indexOf("\n"));
    const beforeId = header.replace(/(?:[ \t]+\^\d{13})?[ \t]*$/, "");
    return header.length - beforeId.length;
  }

  /** parseLine without the wrapping <p> that showdown adds. */
  private parseInline(str: string, vault: string): string {
    return this.parseLine(str, vault)
      .trim()
      .replace(/^<p>([\s\S]*)<\/p>$/, "$1");
  }

  private containsCode(texts: string[]): boolean {
    // The note types with highlighting only exist while the setting is on
    if (!this.settings.codeHighlightSupport) return false;
    return texts.some((text) => /<code\b[^>]*>.*?<\/code>/is.test(text));
  }

  /**
   * Finds the IDs whose card was deleted, i.e. that have no content above them.
   * @param cards The cards of the file. An ID that one of them has is in use.
   */
  public getOrphanIds(file: string, cards: Card[]): OrphanId[] {
    const inUse = new Set(cards.map((card) => card.id));
    const fences = fencedCodeRanges(file);
    return Array.from(file.matchAll(this.regex.orphanIds), (match) => ({
      id: Number(match[1]),
      offset: match.index,
      length: match[0].length,
    })).filter(({ id, offset }) => !inUse.has(id) && !inRanges(fences, offset));
  }

  private parseLine(str: string, vaultName: string) {
    return this.htmlConverter.makeHtml(
      mapOutsideCode(str, (text) =>
        this.mathToAnki(
          this.substituteObsidianLinks(
            this.substituteImageLinks(this.substituteAudioLinks(text)),
            vaultName
          )
        )
      )
    );
  }

  /** The names of the images and audio files embedded in a text. */
  private getMediaLinks(str: string): string[] {
    const links: string[] = [];
    mapOutsideCode(str, (text) => {
      const names = (regex: RegExp) =>
        Array.from(text.matchAll(regex), (match) => match[1]);
      links.push(
        ...names(this.regex.wikiImageLinks),
        ...names(this.regex.markdownImageLinks).map(decodeFileName),
        ...names(this.regex.wikiAudioLinks)
      );
      return text;
    });
    return links;
  }

  public updateCardSource(cards: Card[]) {
    for (const card of cards) {
      if (card.id == null) continue;
      for (const key of Object.keys(card.fields)) {
        if (typeof card.fields[key] === "string") {
          card.fields[key] = card.fields[key].replace(
            /__BLOCK_ID__/g,
            String(card.id)
          );
        }
      }
    }
  }

  private substituteObsidianLinks(str: string, vaultName: string) {
    const linkRegex = /\[\[(.+?)(?:\|(.+?))?\]\]/gim;
    vaultName = encodeURIComponent(vaultName);

    return str.replace(linkRegex, (match, filename, rename) => {
      const href = `obsidian://open?vault=${vaultName}&amp;file=${encodeURIComponent(
        filename + "#^__BLOCK_ID__"
      )}`;
      const fileRename = rename ? rename : filename;
      const link = `<a href="${href}">[[${fileRename}]]</a>`;
      return link;
    });
  }

  private substituteImageLinks(str: string): string {
    const image = (match: string, name: string) =>
      `<img src='${substituteSep(name).replace(/'/g, "&#39;")}'>`;
    return str
      .replace(this.regex.wikiImageLinks, image)
      .replace(this.regex.markdownImageLinks, image);
  }

  private substituteAudioLinks(str: string): string {
    return str.replace(
      this.regex.wikiAudioLinks,
      (match, name) => `[sound:${escapeMarkdown(substituteSep(name))}]`
    );
  }

  private mathToAnki(str: string) {
    const mathBlockRegex = /\$\$(.*?)\$\$/gs;
    str = str.replace(
      mathBlockRegex,
      (match, math) => "\\\\[" + escapeMarkdown(math) + " \\\\]"
    );

    // Not amounts of money: in "$5 and $10" the second $ comes after a space
    // and before a digit, where Obsidian does not end a formula either.
    const mathInlineRegex =
      /(?<!\\)\$(\s[^$\n]*?|[^\s$]|[^\s$][^$\n]*?[^\s$])(?<!\\)\$(?!\d)/g;
    return str.replace(
      mathInlineRegex,
      (match, math) => "\\\\(" + escapeMarkdown(math) + "\\\\)"
    );
  }

  private parseTags(str: string, globalTags: string[]): string[] {
    const tags: string[] = [...globalTags];

    if (str) {
      for (const tag of str.split("#")) {
        let newTag = tag.trim();
        if (newTag) {
          // Replace obsidian hierarchy tags delimeter \ with anki delimeter ::
          newTag = newTag.replace(this.regex.tagHierarchy, "::");
          tags.push(newTag);
        }
      }
    }

    return tags;
  }
}
