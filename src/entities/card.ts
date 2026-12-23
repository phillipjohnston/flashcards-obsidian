import { codeDeckExtension, sourceDeckExtension } from "src/constants";
import { AnkiMedia, AnkiNote, NoteInfo } from "src/services/anki-types";
import { arraysEqual, substituteSep } from "src/utils";

/** What the parser finds out about a card. */
export interface CardContent {
  /** The Anki note ID, or -1 for a card that has none yet. */
  id: number;
  deckName: string;
  initialContent: string;
  fields: Record<string, string>;
  reversed: boolean;
  /** Where in the file the ID of a new card is inserted. */
  endOffset: number;
  tags: string[];
  /** Whether the card already has an ID in the file. */
  inserted: boolean;
  mediaNames: string[];
  containsCode: boolean;
}

export abstract class Card implements CardContent {
  id: number;
  deckName: string;
  initialContent: string;
  fields: Record<string, string>;
  reversed: boolean;
  endOffset: number;
  tags: string[];
  inserted: boolean;
  mediaNames: string[];
  containsCode: boolean;

  mediaBase64Encoded: string[] = [];
  oldTags: string[] = [];
  modelName: string;

  constructor(content: CardContent, modelName: string) {
    Object.assign(this, content);
    this.modelName = modelName;
  }

  /** The text that stores the ID in the file, including any line break. */
  abstract getIdFormat(): string;

  getCard(update: boolean): AnkiNote {
    const note: AnkiNote = {
      deckName: this.deckName,
      modelName: this.modelName,
      fields: this.fields,
      tags: this.tags,
    };
    if (update) {
      note.id = this.id;
    }
    return note;
  }

  getMedias(): AnkiMedia[] {
    return this.mediaBase64Encoded.map((data, index) => ({
      filename: substituteSep(this.mediaNames[index]),
      data,
    }));
  }

  match(note: NoteInfo): boolean {
    // TODO not supported currently
    // if (this.modelName !== note.modelName) {
    //     return false
    // }

    const fields = Object.entries(note.fields);
    // This is the case of a switch from a model to another one. It cannot be handeled
    if (fields.length !== Object.entries(this.fields).length) {
      return true;
    }

    for (const [name, { value }] of fields) {
      if (value !== this.fields[name]) {
        return false;
      }
    }

    return arraysEqual(note.tags, this.tags);
  }
}

/** The name of a note type created by this plugin, e.g. Obsidian-basic-source. */
export function modelNameFor(base: string, content: CardContent): string {
  return (
    base +
    (content.fields["Source"] ? sourceDeckExtension : "") +
    (content.containsCode ? codeDeckExtension : "")
  );
}
