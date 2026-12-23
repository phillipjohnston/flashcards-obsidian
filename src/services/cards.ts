import { App, FileSystemAdapter, FrontMatterCache, TFile } from "obsidian";
import { Card } from "src/entities/card";
import { Inlinecard } from "src/entities/inlinecard";
import {
  ConfirmDeleteModal,
  PendingDeletion,
} from "src/gui/confirm-delete-modal";
import { Regex } from "src/regex";
import { Anki } from "src/services/anki";
import { ensureAnkiRunning } from "src/services/anki-launcher";
import { AnkiMedia, NoteInfo } from "src/services/anki-types";
import { applyEdits, FileEdit } from "src/services/file-edits";
import { OrphanId, Parser } from "src/services/parser";
import { ISettings } from "src/settings";
import { arrayBufferToBase64, errorMessage, substituteSep } from "src/utils";

/** An edit that stores the ID of a new card, or removes an orphaned ID. */
interface NoteEdit extends FileEdit {
  card?: Card;
}

const withFinalNewline = (text: string) =>
  text.endsWith("\n") ? text : text + "\n";

const quote = (cards: Card[]) =>
  cards.map((card) => `'${card.initialContent}'`).join(", ");

export class CardsService {
  private app: App;
  private settings: ISettings;
  private regex: Regex;
  private parser: Parser;
  private anki: Anki;

  private syncing = false;
  /** Messages for the user about the current sync. */
  private notifications: string[] = [];

  constructor(app: App, settings: ISettings) {
    this.app = app;
    this.settings = settings;
    this.regex = new Regex(this.settings);
    this.parser = new Parser(this.regex, this.settings);
    this.anki = new Anki();
  }

  /** Syncs the cards of a note, and returns messages to show to the user. */
  public async execute(file: TFile): Promise<string[]> {
    // Two syncs at once would both add the same new cards
    if (this.syncing) {
      return ["Error: Another sync is still running."];
    }

    this.syncing = true;
    this.notifications = [];
    try {
      this.regex.update(this.settings);
      if (
        !(await ensureAnkiRunning(
          this.anki,
          this.settings.autoStartAnki ?? true
        ))
      ) {
        return ["Error: Anki must be open with AnkiConnect installed."];
      }

      await this.sync(file);
    } catch (err) {
      this.reportError("Something went wrong", err);
    } finally {
      this.syncing = false;
    }

    if (!this.notifications.length) {
      this.notifications.push("Nothing to do. Everything is up to date");
    }
    return this.notifications;
  }

  /**
   * Each step reports its own errors, so that a failure does not keep the later
   * ones from running. Above all, the IDs of new cards must reach the note.
   */
  private async sync(file: TFile) {
    const frontmatter =
      this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const deckName = String(frontmatter["cards-deck"] || this.settings.deck);

    await this.anki.createModels(
      this.settings.sourceSupport,
      this.settings.codeHighlightSupport
    );
    await this.anki.createDeck(deckName);

    const text = withFinalNewline(await this.app.vault.read(file));
    const cards = this.parser.generateFlashcards(
      text,
      deckName,
      this.app.vault.getName(),
      file.basename,
      this.parseGlobalTags(frontmatter),
      frontmatter["cards-overlap"] != null
        ? String(frontmatter["cards-overlap"])
        : undefined
    );
    const orphans = this.parser.getOrphanIds(text, cards);
    const toCreate = cards.filter((card) => !card.inserted);
    const { toUpdate, ankiNotes } = await this.compareWithAnki(cards);
    console.info("Flashcards:", { toCreate, toUpdate, orphans });

    const edits: NoteEdit[] = await this.deleteOrphans(orphans);
    await this.updateCards(toUpdate);
    const added = await this.addCards(toCreate);
    edits.push(...added.map((card) => this.idEdit(card)));
    await this.saveEdits(file, text, edits);

    await this.addSources(added);
    await this.moveToDeck(ankiNotes, deckName);
    await this.saveDeckName(file, frontmatter, deckName);
    await this.uploadMedia(cards, file.path);
  }

  private reportError(message: string, err: unknown) {
    console.error(err);
    this.notifications.push(`Error: ${message} - ${errorMessage(err)}`);
  }

  /** Finds the cards that differ from their note in Anki. */
  private async compareWithAnki(
    cards: Card[]
  ): Promise<{ toUpdate: Card[]; ankiNotes: NoteInfo[] }> {
    const cardsById = new Map<number, Card[]>();
    for (const card of cards.filter((card) => card.inserted)) {
      cardsById.set(card.id, [...(cardsById.get(card.id) ?? []), card]);
    }

    const toUpdate: Card[] = [];
    const ankiNotes: NoteInfo[] = [];
    if (!cardsById.size) return { toUpdate, ankiNotes };

    const infos = await this.anki.getCards([...cardsById.keys()]);
    const notes = new Map(infos.map((info) => [info.noteId, info]));
    for (const [id, sameId] of cardsById) {
      const note = notes.get(id);
      if (!note) {
        this.notifications.push(`Error: Card with ID ${id} is not in Anki!`);
        continue;
      }
      if (sameId.length > 1) {
        // Updating would replace one card's note with the content of another
        this.notifications.push(
          `Error: ${sameId.length} cards share the ID ${id}, so none of them was updated: ${quote(sameId)}. Remove the ID from the cards it does not belong to.`
        );
        continue;
      }

      ankiNotes.push(note);
      const [card] = sameId;
      if (this.settings.sourceSupport) {
        this.parser.updateCardSource([card]);
      }
      if (!card.match(note)) {
        card.oldTags = note.tags;
        toUpdate.push(card);
      }
    }
    return { toUpdate, ankiNotes };
  }

  /** Deletes cards that were removed from the note, after confirmation. */
  private async deleteOrphans(orphans: OrphanId[]): Promise<NoteEdit[]> {
    if (!orphans.length) return [];

    const ids = [...new Set(orphans.map(({ id }) => id))];
    try {
      if (
        (this.settings.confirmBeforeDelete ?? true) &&
        !(await ConfirmDeleteModal.ask(
          this.app,
          await this.describeDeletions(ids)
        ))
      ) {
        this.notifications.push(
          `Kept ${ids.length} card(s) in Anki; their IDs remain in the note.`
        );
        return [];
      }

      await this.anki.deleteCards(ids);
    } catch (err) {
      this.reportError("Could not delete the card from Anki", err);
      return [];
    }

    this.notifications.push(
      `Deleted successfully ${ids.length}/${ids.length} cards.`
    );
    return orphans.map(({ offset, length }) => ({
      offset,
      remove: length,
      insert: "",
    }));
  }

  private async describeDeletions(ids: number[]): Promise<PendingDeletion[]> {
    const infos = await this.anki.getCards(ids);
    return ids.map((id, i) => {
      const fields = Object.values(infos[i]?.fields ?? {});
      const front = (fields.find((f) => f.order === 0)?.value ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        id,
        front: front.length > 120 ? front.slice(0, 117) + "…" : front,
      };
    });
  }

  private async updateCards(cards: Card[]) {
    if (!cards.length) return;
    try {
      const errors = await this.anki.updateCards(cards);
      errors.forEach((error, i) => {
        if (error) {
          this.reportError(`Could not update ${quote([cards[i]])}`, error);
        }
      });
      const updated = errors.filter((error) => !error).length;
      this.notifications.push(
        `Updated successfully ${updated}/${cards.length} cards.`
      );
    } catch (err) {
      this.reportError("Could not update cards on Anki", err);
    }
  }

  /** Adds new cards to Anki, and returns those that now have an ID. */
  private async addCards(cards: Card[]): Promise<Card[]> {
    if (!cards.length) return [];
    try {
      const replies = await this.anki.addCards(cards);
      const added: Card[] = [];
      replies.forEach(({ result, error }, i) => {
        if (result) {
          cards[i].id = result;
          added.push(cards[i]);
        } else {
          this.reportError(`Could not add ${quote([cards[i]])}`, error);
        }
      });

      // A reversed note has two cards
      const count = (cards: Card[]) =>
        cards.reduce((sum, card) => sum + (card.reversed ? 2 : 1), 0);
      this.notifications.push(
        `Inserted successfully ${count(added)}/${count(cards)} cards.`
      );
      return added;
    } catch (err) {
      this.reportError(`Could not write cards on Anki: ${quote(cards)}`, err);
      return [];
    }
  }

  private idEdit(card: Card): NoteEdit {
    let insert = card.getIdFormat();
    if (card instanceof Inlinecard) {
      insert = (this.settings.inlineID ? " " : "\n") + insert;
    }
    return { card, offset: card.endOffset, remove: 0, insert };
  }

  private async saveEdits(file: TFile, original: string, edits: NoteEdit[]) {
    if (!edits.length) return;

    let unsaved = edits;
    try {
      // The note may have changed since it was read, so edit what is there now
      await this.app.vault.process(file, (current) => {
        const { text, failed } = applyEdits(
          original,
          withFinalNewline(current),
          edits
        );
        unsaved = failed;
        return text;
      });
    } catch (err) {
      unsaved = edits;
      this.reportError("Could not update the file", err);
    }

    for (const { card } of unsaved) {
      if (card) {
        this.notifications.push(
          `Error: The ID of ${quote([card])} could not be written to the note. Add it by hand: ^${card.id}`
        );
      }
    }
  }

  /** Links new cards to their block, which takes the ID that Anki gave them. */
  private async addSources(cards: Card[]) {
    if (!this.settings.sourceSupport || !cards.length) return;
    try {
      this.parser.updateCardSource(cards);
      cards.forEach((card) => (card.oldTags = card.tags));
      const error = (await this.anki.updateCards(cards)).find((e) => e);
      if (error) throw new Error(error);
    } catch (err) {
      this.reportError("Could not add the source to new cards", err);
    }
  }

  private async moveToDeck(notes: NoteInfo[], deckName: string) {
    const cardIds = notes.flatMap((note) => note.cards);
    if (!cardIds.length) return;
    try {
      const [first] = await this.anki.cardsInfo([cardIds[0]]);
      if (first.deckName !== deckName) {
        await this.anki.changeDeck(cardIds, deckName);
        this.notifications.push("Cards moved in new deck");
      }
    } catch (err) {
      this.reportError("Could not move the cards to the deck", err);
    }
  }

  /** Records the deck in a note that does not name one yet. */
  private async saveDeckName(
    file: TFile,
    frontmatter: FrontMatterCache,
    deckName: string
  ) {
    if (frontmatter["cards-deck"]) return;
    try {
      await this.app.fileManager.processFrontMatter(file, (current) => {
        current["cards-deck"] ||= deckName;
      });
    } catch (err) {
      this.reportError("Could not write the deck to the note", err);
    }
  }

  // Currently the media are created for every run, this is not a problem since Anki APIs overwrite the file
  // A more efficient way would be to keep track of the medias saved
  private async uploadMedia(cards: Card[], sourcePath: string) {
    if (!(this.app.vault.adapter instanceof FileSystemAdapter)) return;

    try {
      if (this.settings.codeHighlightSupport) {
        await this.anki.storeCodeHighlightMedias();
      }

      const files: AnkiMedia[] = [];
      for (const name of new Set(cards.flatMap((card) => card.mediaNames))) {
        try {
          const file = this.app.metadataCache.getFirstLinkpathDest(
            name,
            sourcePath
          );
          if (!file) throw new Error("file not found");
          files.push({
            filename: substituteSep(name),
            data: arrayBufferToBase64(await this.app.vault.readBinary(file)),
          });
        } catch (err) {
          this.reportError(`Could not read media ${name}`, err);
        }
      }

      const errors = await this.anki.storeMediaFiles(files);
      errors.forEach((error, i) => {
        if (error) {
          this.reportError(`Could not upload ${files[i].filename}`, error);
        }
      });
    } catch (err) {
      this.reportError("Could not upload medias", err);
    }
  }

  private parseGlobalTags(frontmatter: FrontMatterCache): string[] {
    let globalTags: string[] = [];

    if (frontmatter["cards-tags"]) {
      globalTags = globalTags.concat(frontmatter["cards-tags"]);
    }

    // TODO: could put this around an option to remove it if there's no
    // desire to use global file tags
    if (this.settings.includeGlobalTags && frontmatter["tags"]) {
      globalTags = globalTags.concat(frontmatter["tags"]);
    }

    return globalTags;
  }
}
