// The parts of the AnkiConnect API (version 6) that this plugin uses.
// https://github.com/FooSoft/anki-connect

export interface AnkiNote {
  id?: number;
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags: string[];
}

export interface AnkiMedia {
  filename: string;
  /** Base64 */
  data: string;
}

/** An entry of `notesInfo`. A note that is not in Anki is an empty object. */
export interface NoteInfo {
  noteId?: number;
  modelName?: string;
  tags?: string[];
  fields?: Record<string, { value: string; order: number }>;
  cards?: number[];
}

/** An entry of `cardsInfo`. A card that is not in Anki is an empty object. */
export interface CardInfo {
  cardId?: number;
  deckName?: string;
}

export interface AnkiAction {
  action: string;
  version?: number;
  params?: object;
}

export interface AnkiReply<T> {
  result: T;
  error: string | null;
}

export interface PermissionReply {
  permission: "granted" | "denied";
}
