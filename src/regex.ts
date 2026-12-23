import { ISettings } from "src/settings";

export class Regex {
  headingsRegex: RegExp;
  wikiImageLinks: RegExp;
  markdownImageLinks: RegExp;
  wikiAudioLinks: RegExp;
  orphanIds: RegExp;
  tagHierarchy: RegExp;
  flashscardsWithTag: RegExp;
  cardsInlineStyle: RegExp;
  cardsSpacedStyle: RegExp;
  cardsOverlapStyle: RegExp;

  constructor(settings: ISettings) {
    this.update(settings);
  }

  public update(settings: ISettings) {
    // https://regex101.com/r/BOieWh/1
    this.headingsRegex = /^ {0,3}(#{1,6}) +([^\n]+?) ?((?: *#\S+)*) *$/gim;

    // Supported images https://publish.obsidian.md/help/How+to/Embed+files
    this.wikiImageLinks =
      /!\[\[([^[\]|\n]*\.(?:png|jpg|jpeg|gif|bmp|svg|tiff))[^[\]\n]*\]\]/gim;
    // Not URLs, which Anki can load by itself. The name may contain (one level
    // of) parentheses.
    this.markdownImageLinks =
      /!\[\]\((?![a-z]+:\/\/)((?:[^()\n]|\([^()\n]*\))*\.(?:png|jpg|jpeg|gif|bmp|svg|tiff))[^()\n]*\)/gim;

    this.wikiAudioLinks =
      /!\[\[([^[\]|\n]*\.(?:mp3|webm|wav|m4a|ogg|3gp|flac))[^[\]\n]*\]\]/gim;

    // A block ID below a blank line. The match covers the blank lines after it,
    // but not the indentation of the next line with content.
    this.orphanIds = /(?<=^\s*\n)\^(\d{13})(?:[ \t]*\n)*/gm;

    this.tagHierarchy = /\//gm;

    // Cards
    const flags = "gimu";
    // Not preceded by text, or it would be the target of a [[Note#^ID]] link
    const id = "(?<!\\S)\\^\\d{13}";
    // Anchored to the start of a line, or the question could begin in the middle
    // of a tag that it is not allowed to contain.
    // https://regex101.com/r/p3yQwY/2
    let str =
      "^( {0,3}[#]*)((?:(?!#" +
      settings.flashcardsTag +
      "\\b|" +
      id +
      ")[^\\n]\\n?)+?)(#" +
      settings.flashcardsTag +
      "(?:[/-]reverse)?)(?![/\\-\\w])((?: *#[\\p{Number}\\p{Letter}\\-\\/_]+)*) *?\\n+((?:[^\\n]\\n?)*?(?=" +
      id +
      "|$))(?:\\^(\\d{13}))?";
    this.flashscardsWithTag = new RegExp(str, flags);

    // https://regex101.com/r/8wmOo8/1
    const sepLongest =
      settings.inlineSeparator.length >= settings.inlineSeparatorReverse.length
        ? settings.inlineSeparator
        : settings.inlineSeparatorReverse;
    const sepShortest =
      settings.inlineSeparator.length < settings.inlineSeparatorReverse.length
        ? settings.inlineSeparator
        : settings.inlineSeparatorReverse;
    // sepLongest is the longest between the inlineSeparator and the inlineSeparatorReverse because if the order is ::|::: then always the first will be matched
    // sepShortest is the shortest
    // The ID is on the same line or at the start of the next one, whatever the
    // inlineID setting is now. Past a blank line it belongs to a deleted card.
    str =
      "( {0,3}[#]{0,6})?(?:(?:[\\t ]*)(?:\\d+\\.|[-+*]|#{1,6}))?(.+?) ?(" +
      sepLongest +
      "|" +
      sepShortest +
      ") ?(.+?)((?: *#[\\p{Number}\\p{Letter}\\-\\/_]+)+)?(?:(?:[ \\t]+|[ \\t]*\\n[ \\t]*)\\^(\\d{13})|[ \\t]*$)";
    this.cardsInlineStyle = new RegExp(str, flags);

    // https://regex101.com/r/HOXF5E/1
    str =
      "^( {0,3}[#]*)((?:(?!#" +
      settings.flashcardsTag +
      "\\b|" +
      id +
      ")[^\\n]\\n?)+?)(#" +
      settings.flashcardsTag +
      "[/-]spaced)((?: *#[\\p{Number}\\p{Letter}\\-\\/_]+)*)[ \\t]*(?:\\n?\\^(\\d{13})|\\n|$)";
    this.cardsSpacedStyle = new RegExp(str, flags);

    // Overlapping cloze: a title line tagged #<tag>/overlap followed by a list
    // or by plain lines (e.g. a poem), up to the next blank line.
    //   - Three Times #anki/overlap %%overlap: 2,1%% ^1234567890123
    //   \t1. Past
    //   \t2. Present
    // 1: line prefix (heading/list marker), 2: title, 3: extra tags,
    // 4: overlap spec from the %%overlap: ...%% comment, 5: (unused, empty),
    // 6: Anki ID, 7: item lines (non-blank)
    str =
      "^([ \\t]*(?:#{1,6} +|[-+*] +|\\d+[.)] +)?)([^\\n]+?) +#" +
      settings.flashcardsTag +
      "[/-]overlap((?: +#[\\p{Number}\\p{Letter}\\-\\/_]+)*)(?:[ \\t]*%%\\s*overlap:?\\s*([^%\\n]*?)\\s*%%)?()(?:[ \\t]+\\^(\\d{13}))?[ \\t]*\\n" +
      "((?:(?![^\\n]*#" +
      settings.flashcardsTag +
      "[/-]overlap)[ \\t]*\\S[^\\n]*(?:\\n|$))+)";
    this.cardsOverlapStyle = new RegExp(str, flags);
  }
}
