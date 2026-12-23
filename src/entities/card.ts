import { codeDeckExtension, sourceDeckExtension } from "src/constants";
import { AnkiNote, NoteInfo } from "src/services/anki-types";
import { missingTags, obsoleteTags } from "src/utils";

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

  /** Whether the note in Anki needs no update. */
  match(note: NoteInfo): boolean {
    const fields = Object.entries(this.fields);
    // The note has another note type, for example because source support was
    // turned on later. It cannot be updated.
    if (fields.some(([name]) => !(name in note.fields))) {
      return true;
    }

    return (
      fields.every(([name, value]) => note.fields[name].value === value) &&
      !missingTags(this.tags, note.tags).length &&
      !obsoleteTags(note.tags, this.tags).length
    );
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
