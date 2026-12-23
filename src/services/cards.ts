import { Anki } from "src/services/anki";
import {
  App,
  FileSystemAdapter,
  FrontMatterCache,
  Notice,
  TFile,
} from "obsidian";
import { Parser } from "src/services/parser";
import { ISettings } from "src/settings";
import { Card } from "src/entities/card";
import { arrayBufferToBase64 } from "src/utils";
import { Regex } from "src/regex";
import { noticeTimeout } from "src/constants";
import { NoteInfo } from "src/services/anki-types";
import { Inlinecard } from "src/entities/inlinecard";
import { ensureAnkiRunning } from "src/services/anki-launcher";
import {
  ConfirmDeleteModal,
  PendingDeletion,
} from "src/gui/confirm-delete-modal";

export class CardsService {
  private app: App;
  private settings: ISettings;
  private regex: Regex;
  private parser: Parser;
  private anki: Anki;

  private updateFile: boolean;
  // Edits to this.file, expressed against the file as originally read.
  // Applied together (bottom-up) so offsets never go stale.
  private fileEdits: { offset: number; remove: number; insert: string }[];
  private file: string;
  private notifications: string[];

  constructor(app: App, settings: ISettings) {
    this.app = app;
    this.settings = settings;
    this.regex = new Regex(this.settings);
    this.parser = new Parser(this.regex, this.settings);
    this.anki = new Anki();
  }

  public async execute(activeFile: TFile): Promise<string[]> {
    this.regex.update(this.settings);

    if (
      !(await ensureAnkiRunning(this.anki, this.settings.autoStartAnki ?? true))
    ) {
      return ["Error: Anki must be open with AnkiConnect installed."];
    }

    // Init for the execute phase
    this.updateFile = false;
    this.fileEdits = [];
    this.notifications = [];
    const filePath = activeFile.basename;
    const sourcePath = activeFile.path;
    const fileCachedMetadata = this.app.metadataCache.getFileCache(activeFile);
    const vaultName = this.app.vault.getName();
    let globalTags: string[] = undefined;

    // Parse frontmatter
    const frontmatter = fileCachedMetadata.frontmatter;
    let deckName = this.settings.deck;
    if (frontmatter["cards-deck"]) {
      deckName = frontmatter["cards-deck"];
      globalTags = this.parseGlobalTags(frontmatter);
    }

    try {
      this.anki.storeCodeHighlightMedias();
      await this.anki.createModels(
        this.settings.sourceSupport,
        this.settings.codeHighlightSupport
      );
      await this.anki.createDeck(deckName);
      this.file = await this.app.vault.read(activeFile);
      if (!this.file.endsWith("\n")) {
        this.file += "\n";
      }

      // TODO with empty check that does not call ankiCards line
      const ankiBlocks = this.parser.getAnkiIDsBlocks(this.file);
      const ankiCards = ankiBlocks
        ? await this.anki.getCards(this.getAnkiIDs(ankiBlocks))
        : undefined;

      const cards: Card[] = this.parser.generateFlashcards(
        this.file,
        deckName,
        vaultName,
        filePath,
        globalTags,
        frontmatter?.["cards-overlap"] != null
          ? String(frontmatter["cards-overlap"])
          : undefined
      );
      const [cardsToCreate, cardsToUpdate, cardsNotInAnki] =
        this.filterByUpdate(ankiCards, cards);
      const cardIds: number[] = this.getCardsIds(ankiCards, cards);
      const cardsToDelete: number[] = this.parser.getCardsToDelete(this.file);

      console.info("Flashcards: Cards to create");
      console.info(cardsToCreate);
      console.info("Flashcards: Cards to update");
      console.info(cardsToUpdate);
      console.info("Flashcards: Cards to delete");
      console.info(cardsToDelete);
      if (cardsNotInAnki) {
        console.info("Flashcards: Cards not in Anki (maybe deleted)");
        for (const card of cardsNotInAnki) {
          this.notifications.push(
            `Error: Card with ID ${card.id} is not in Anki!`
          );
        }
      }
      console.info(cardsNotInAnki);

      this.insertMedias(cards, sourcePath);
      await this.deleteCardsOnAnki(cardsToDelete, ankiBlocks);
      await this.updateCardsOnAnki(cardsToUpdate);
      await this.insertCardsOnAnki(cardsToCreate);

      // Update decks if needed
      const deckNeedToBeChanged = await this.deckNeedToBeChanged(
        cardIds,
        deckName
      );
      if (deckNeedToBeChanged) {
        try {
          this.anki.changeDeck(cardIds, deckName);
          this.notifications.push("Cards moved in new deck");
        } catch {
          return ["Error: Could not update deck the file."];
        }
      }

      // Update file
      this.applyFileEdits();
      if (this.updateFile) {
        try {
          this.app.vault.modify(activeFile, this.file);
        } catch (err) {
          Error("Could not update the file.");
          return ["Error: Could not update the file."];
        }
      }

      this.updateFrontmatter(frontmatter, deckName);

      if (!this.notifications.length) {
        this.notifications.push("Nothing to do. Everything is up to date");
      }
      return this.notifications;
    } catch (err) {
      console.error(err);
      const errorMessage =
        "Error: Something went wrong - " +
        (err instanceof Error ? err.message : String(err));
      new Notice(errorMessage, noticeTimeout);
      return [errorMessage];
    }
  }

  private async insertMedias(cards: Card[], sourcePath: string) {
    try {
      // Currently the media are created for every run, this is not a problem since Anki APIs overwrite the file
      // A more efficient way would be to keep track of the medias saved
      await this.generateMediaLinks(cards, sourcePath);
      await this.anki.storeMediaFiles(cards);
    } catch (err) {
      console.error(err);
      const errorMessage =
        "Error: Could not upload medias - " +
        (err instanceof Error ? err.message : String(err));
      new Notice(errorMessage, noticeTimeout);
      this.notifications.push(errorMessage);
    }
  }

  private async generateMediaLinks(cards: Card[], sourcePath: string) {
    if (this.app.vault.adapter instanceof FileSystemAdapter) {
      for (const card of cards) {
        for (const media of card.mediaNames) {
          const image = this.app.metadataCache.getFirstLinkpathDest(
            decodeURIComponent(media),
            sourcePath
          );
          try {
            const binaryMedia = await this.app.vault.readBinary(image);
            card.mediaBase64Encoded.push(arrayBufferToBase64(binaryMedia));
          } catch (err) {
            const errorMessage =
              "Error: Could not read media - " +
              (err instanceof Error ? err.message : String(err));
            console.error(errorMessage);
            new Notice(errorMessage, noticeTimeout);
            this.notifications.push(errorMessage);
          }
        }
      }
    }
  }

  private async insertCardsOnAnki(cardsToCreate: Card[]): Promise<number> {
    if (cardsToCreate.length) {
      let insertedCards = 0;
      try {
        const ids = await this.anki.addCards(cardsToCreate);
        // Add IDs from response to Flashcard[]
        ids.map((id: number, index: number) => {
          cardsToCreate[index].id = id;
        });

        let total = 0;
        cardsToCreate.forEach((card) => {
          if (card.id === null) {
            const errorMessage = `Error, could not add: '${card.initialContent}'`;
            new Notice(errorMessage, noticeTimeout);
            this.notifications.push(errorMessage);
          } else {
            card.reversed ? (insertedCards += 2) : insertedCards++;
          }
          card.reversed ? (total += 2) : total++;
        });

        if (this.settings.sourceSupport) {
          this.parser.updateCardSource(cardsToCreate);
          this.anki.updateCards(cardsToCreate);
        }

        this.writeAnkiBlocks(cardsToCreate);

        this.notifications.push(
          `Inserted successfully ${insertedCards}/${total} cards.`
        );
        return insertedCards;
      } catch (err) {
        console.error(err);
        const errorMsg = err instanceof Error ? err.message : String(err);
        const cardsList = cardsToCreate
          .map(
            (card, idx) =>
              `  ${idx + 1}. ${card.initialContent.substring(0, 100)}${card.initialContent.length > 100 ? "..." : ""}`
          )
          .join("\n");
        const errorMessage = `Error: Could not write cards on Anki - ${errorMsg}\n\nAttempted to create:\n${cardsList}`;
        new Notice(errorMessage, noticeTimeout);
        this.notifications.push(errorMessage);
      }
    }
  }

  private updateFrontmatter(frontmatter: FrontMatterCache, deckName: string) {
    const activeFile = this.app.workspace.getActiveFile();

    this.app.fileManager.processFrontMatter(activeFile, (frontmatter) => {
      frontmatter["cards-deck"] = deckName;
    });
  }

  private writeAnkiBlocks(cardsToCreate: Card[]) {
    for (const card of cardsToCreate) {
      // Card.id cannot be null, because if written already previously it has an ID,
      //   if it has been inserted it has an ID too
      if (card.id !== null && !card.inserted) {
        let id = card.getIdFormat();
        if (card instanceof Inlinecard) {
          if (this.settings.inlineID) {
            id = " " + id;
          } else {
            id = "\n" + id;
          }
        }
        this.fileEdits.push({ offset: card.endOffset, remove: 0, insert: id });
      }
    }
  }

  private applyFileEdits() {
    if (!this.fileEdits.length) return;
    // Bottom-up so earlier offsets stay valid; stable sort keeps same-offset order
    const edits = this.fileEdits
      .map((e, i) => ({ ...e, i }))
      .sort((a, b) => b.offset - a.offset || b.i - a.i);
    for (const e of edits) {
      this.file =
        this.file.substring(0, e.offset) +
        e.insert +
        this.file.substring(e.offset + e.remove);
    }
    this.fileEdits = [];
    this.updateFile = true;
  }

  private async updateCardsOnAnki(cards: Card[]): Promise<number> {
    if (cards.length) {
      try {
        if (this.settings.sourceSupport) {
          this.parser.updateCardSource(cards);
        }
        this.anki.updateCards(cards);
        this.notifications.push(
          `Updated successfully ${cards.length}/${cards.length} cards.`
        );
      } catch (err) {
        console.error(err);
        const errorMessage =
          "Error: Could not update cards on Anki - " +
          (err instanceof Error ? err.message : String(err));
        new Notice(errorMessage, noticeTimeout);
        this.notifications.push(errorMessage);
      }

      return cards.length;
    }
  }

  private async describeDeletions(ids: number[]): Promise<PendingDeletion[]> {
    let infos: NoteInfo[] = [];
    try {
      infos = await this.anki.getCards(ids);
    } catch (err) {
      console.error(err);
    }
    return ids.map((id, i) => {
      const fields = infos[i]?.fields ?? {};
      const first = Object.values(fields).find((f) => f.order === 0);
      const front = (first?.value ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        id,
        front: front.length > 120 ? front.slice(0, 117) + "…" : front,
      };
    });
  }

  public async deleteCardsOnAnki(
    cards: number[],
    ankiBlocks: RegExpMatchArray[]
  ): Promise<number> {
    if (!cards.length) return 0;

    if (
      (this.settings.confirmBeforeDelete ?? true) &&
      !(await ConfirmDeleteModal.ask(
        this.app,
        await this.describeDeletions(cards)
      ))
    ) {
      this.notifications.push(
        `Kept ${cards.length} card(s) in Anki; their IDs remain in the note.`
      );
      return 0;
    }

    try {
      await this.anki.deleteCards(cards);
    } catch (err) {
      console.error(err);
      const errorMessage =
        "Error: Could not delete the card from Anki - " +
        (err instanceof Error ? err.message : String(err));
      new Notice(errorMessage, noticeTimeout);
      this.notifications.push(errorMessage);
      return 0;
    }

    // Remove the orphaned ID blocks (block IDs with no content above them)
    let deletedCards = 0;
    for (const block of ankiBlocks) {
      if (cards.includes(Number(block[1]))) {
        this.fileEdits.push({
          offset: block.index,
          remove: block[0].length,
          insert: "",
        });
        deletedCards++;
      }
    }
    this.notifications.push(
      `Deleted successfully ${deletedCards}/${cards.length} cards.`
    );

    return deletedCards;
  }

  private getAnkiIDs(blocks: RegExpMatchArray[]): number[] {
    const IDs: number[] = [];
    for (const b of blocks) {
      IDs.push(Number(b[1]));
    }

    return IDs;
  }

  public filterByUpdate(ankiCards: NoteInfo[], generatedCards: Card[]) {
    let cardsToCreate: Card[] = [];
    const cardsToUpdate: Card[] = [];
    const cardsNotInAnki: Card[] = [];

    if (ankiCards) {
      for (const flashcard of generatedCards) {
        // Inserted means that anki blocks are available, that means that the card should
        // 	(the user can always delete it) be in Anki
        let ankiCard = undefined;
        if (flashcard.inserted) {
          ankiCard = ankiCards.filter(
            (card) => Number(card.noteId) === flashcard.id
          )[0];
          if (!ankiCard) {
            cardsNotInAnki.push(flashcard);
          } else if (!flashcard.match(ankiCard)) {
            flashcard.oldTags = ankiCard.tags;
            cardsToUpdate.push(flashcard);
          }
        } else {
          cardsToCreate.push(flashcard);
        }
      }
    } else {
      cardsToCreate = [...generatedCards];
    }

    return [cardsToCreate, cardsToUpdate, cardsNotInAnki];
  }

  public async deckNeedToBeChanged(cardsIds: number[], deckName: string) {
    const cardsInfo = await this.anki.cardsInfo(cardsIds);
    console.log("Flashcards: Cards info");
    console.log(cardsInfo);
    if (cardsInfo.length !== 0) {
      return cardsInfo[0].deckName !== deckName;
    }

    return false;
  }

  public getCardsIds(ankiCards: NoteInfo[], generatedCards: Card[]): number[] {
    let ids: number[] = [];

    if (ankiCards) {
      for (const flashcard of generatedCards) {
        let ankiCard = undefined;
        if (flashcard.inserted) {
          ankiCard = ankiCards.filter(
            (card) => Number(card.noteId) === flashcard.id
          )[0];
          if (ankiCard) {
            ids = ids.concat(ankiCard.cards);
          }
        }
      }
    }

    return ids;
  }

  public parseGlobalTags(frontmatter: FrontMatterCache): string[] {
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
