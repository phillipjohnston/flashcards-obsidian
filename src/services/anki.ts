import { Card } from "src/entities/card";
import {
  AnkiAction,
  AnkiMedia,
  AnkiReply,
  CardInfo,
  NoteInfo,
  PermissionReply,
} from "src/services/anki-types";
import {
  sourceField,
  codeScript,
  highlightjsBase64,
  hihglightjsInitBase64,
  highlightCssBase64,
  codeDeckExtension,
  sourceDeckExtension,
} from "src/constants";
import { missingTags, obsoleteTags } from "src/utils";

export class Anki {
  /**
   * Creates the note types that do not exist yet. The others report an error,
   * which is expected and ignored.
   */
  public async createModels(
    sourceSupport: boolean,
    codeHighlightSupport: boolean
  ) {
    let models = this.getModels(sourceSupport, false);
    if (codeHighlightSupport) {
      models = models.concat(this.getModels(sourceSupport, true));
    }

    await this.multi(models);
  }

  public async createDeck(deckName: string): Promise<number> {
    return this.invoke("createDeck", { deck: deckName });
  }

  /** Returns an error, or null, for each file. */
  public async storeMediaFiles(files: AnkiMedia[]): Promise<(string | null)[]> {
    const replies = await this.multi(
      files.map((file) => ({ action: "storeMediaFile", params: file }))
    );
    return replies.map((reply) => reply.error);
  }

  public async storeCodeHighlightMedias() {
    const fileExists = await this.invoke("retrieveMediaFile", {
      filename: "_highlightInit.js",
    });
    if (fileExists) return;

    const errors = await this.storeMediaFiles([
      { filename: "_highlight.js", data: highlightjsBase64 },
      { filename: "_highlight.css", data: highlightCssBase64 },
      // Last, because its presence means that the others are there
      { filename: "_highlightInit.js", data: hihglightjsInitBase64 },
    ]);
    const error = errors.find((e) => e);
    if (error) throw new Error(error);
  }

  /**
   * Adds the cards one by one. `addNotes` would add none of them if one is
   * refused, for example because it is a duplicate.
   */
  public async addCards(cards: Card[]): Promise<AnkiReply<number | null>[]> {
    return this.multi<number | null>(
      cards.map((card) => ({
        action: "addNote",
        params: { note: card.getCard(false) },
      }))
    );
  }

  /**
   * Updates the fields and tags of cards that are in Anki, and returns an
   * error, or null, for each card.
   *
   * Be aware of https://github.com/FooSoft/anki-connect/issues/82. If the Browse pane is opened on Anki,
   * the update does not change all the cards.
   */
  public async updateCards(cards: Card[]): Promise<(string | null)[]> {
    const actions: AnkiAction[] = [];
    const owners: number[] = [];

    cards.forEach((card, index) => {
      // Unfortunately https://github.com/FooSoft/anki-connect/issues/183
      // This means that the delta from the current tags on Anki and the generated one should be added/removed
      // That's what the current approach does, but in the future if the API it is made more consistent
      //  then mergeTags(...) is not needed anymore
      const cardActions = [
        { action: "updateNoteFields", params: { note: card.getCard(true) } },
        ...this.mergeTags(card.oldTags, card.tags, card.id),
      ];
      actions.push(...cardActions);
      owners.push(...cardActions.map(() => index));
    });

    const errors: (string | null)[] = cards.map(() => null);
    (await this.multi(actions)).forEach(({ error }, i) => {
      errors[owners[i]] ??= error;
    });
    return errors;
  }

  /** Moves cards to a deck. These are the IDs of cards, not of their notes. */
  public async changeDeck(cardIds: number[], deckName: string) {
    return this.invoke("changeDeck", { cards: cardIds, deck: deckName });
  }

  public async cardsInfo(ids: number[]): Promise<CardInfo[]> {
    return await this.invoke("cardsInfo", { cards: ids });
  }

  public async getCards(ids: number[]): Promise<NoteInfo[]> {
    return await this.invoke("notesInfo", { notes: ids });
  }

  public async deleteCards(ids: number[]) {
    return this.invoke("deleteNotes", { notes: ids });
  }

  public async ping(): Promise<boolean> {
    return (await this.invoke("version")) === 6;
  }

  private mergeTags(
    oldTags: string[],
    newTags: string[],
    noteId: number
  ): AnkiAction[] {
    const action = (name: string) => (tag: string) => ({
      action: name,
      params: { notes: [noteId], tags: tag },
    });
    return [
      ...missingTags(newTags, oldTags).map(action("addTags")),
      ...obsoleteTags(oldTags, newTags).map(action("removeTags")),
    ];
  }

  /**
   * Runs several actions in one request. An action that fails does not stop the
   * others or reject the promise, so callers have to look at each reply.
   */
  private async multi<T>(actions: AnkiAction[]): Promise<AnkiReply<T>[]> {
    if (!actions.length) return [];
    return this.invoke("multi", {
      // The version makes every reply an object with a result and an error
      actions: actions.map((action) => ({ ...action, version: 6 })),
    });
  }

  private invoke<T>(action: string, params = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.addEventListener("error", () =>
        reject(new Error("failed to issue request"))
      );
      xhr.addEventListener("load", () => {
        try {
          const response: AnkiReply<T> = JSON.parse(xhr.responseText);
          if (!("error" in response && "result" in response)) {
            throw new Error("unexpected response from AnkiConnect");
          }
          if (response.error) {
            throw new Error(response.error);
          }
          resolve(response.result);
        } catch (e) {
          reject(e);
        }
      });

      xhr.open("POST", "http://127.0.0.1:8765");
      xhr.send(JSON.stringify({ action, version: 6, params }));
    });
  }

  private getModels(
    sourceSupport: boolean,
    codeHighlightSupport: boolean
  ): AnkiAction[] {
    let sourceFieldContent = "";
    let codeScriptContent = "";
    let sourceExtension = "";
    let codeExtension = "";
    if (sourceSupport) {
      sourceFieldContent = "\r\n" + sourceField;
      sourceExtension = sourceDeckExtension;
    }

    if (codeHighlightSupport) {
      codeScriptContent = "\r\n" + codeScript + "\r\n";
      codeExtension = codeDeckExtension;
    }

    const css =
      '.card {\r\n font-family: arial;\r\n font-size: 20px;\r\n text-align: center;\r\n color: black;\r\n background-color: white;\r\n}\r\n\r\n.card pre {\r\n  text-align: left;\r\n}\r\n\r\n.tag::before {\r\n\tcontent: "#";\r\n}\r\n\r\n.tag {\r\n  color: white;\r\n  background-color: #9F2BFF;\r\n  border: none;\r\n  font-size: 11px;\r\n  font-weight: bold;\r\n  padding: 1px 8px;\r\n  margin: 0px 3px;\r\n  text-align: center;\r\n  text-decoration: none;\r\n  cursor: pointer;\r\n  border-radius: 14px;\r\n  display: inline;\r\n  vertical-align: middle;\r\n}\r\n';
    const front = `{{Front}}\r\n<p class="tags">{{Tags}}</p>\r\n\r\n<script>\r\n    var tagEl = document.querySelector('.tags');\r\n    var tags = tagEl.innerHTML.split(' ');\r\n    var html = '';\r\n    tags.forEach(function(tag) {\r\n\tif (tag) {\r\n\t    var newTag = '<span class="tag">' + tag + '</span>';\r\n           html += newTag;\r\n    \t    tagEl.innerHTML = html;\r\n\t}\r\n    });\r\n    \r\n</script>${codeScriptContent}`;
    const back = `{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}${sourceFieldContent}`;
    const frontReversed = `{{Back}}\r\n<p class="tags">{{Tags}}</p>\r\n\r\n<script>\r\n    var tagEl = document.querySelector('.tags');\r\n    var tags = tagEl.innerHTML.split(' ');\r\n    var html = '';\r\n    tags.forEach(function(tag) {\r\n\tif (tag) {\r\n\t    var newTag = '<span class="tag">' + tag + '</span>';\r\n           html += newTag;\r\n    \t    tagEl.innerHTML = html;\r\n\t}\r\n    });\r\n    \r\n</script>${codeScriptContent}`;
    const backReversed = `{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}${sourceFieldContent}`;
    const prompt = `{{Prompt}}\r\n<p class="tags">🧠spaced {{Tags}}</p>\r\n\r\n<script>\r\n    var tagEl = document.querySelector('.tags');\r\n    var tags = tagEl.innerHTML.split(' ');\r\n    var html = '';\r\n    tags.forEach(function(tag) {\r\n\tif (tag) {\r\n\t    var newTag = '<span class="tag">' + tag + '</span>';\r\n           html += newTag;\r\n    \t    tagEl.innerHTML = html;\r\n\t}\r\n    });\r\n    \r\n</script>${codeScriptContent}`;
    const promptBack = `{{FrontSide}}\n\n<hr id=answer>🧠 Review done.${sourceFieldContent}`;

    let classicFields = ["Front", "Back"];
    let promptFields = ["Prompt"];
    if (sourceSupport) {
      classicFields = classicFields.concat("Source");
      promptFields = promptFields.concat("Source");
    }

    const obsidianBasic = {
      action: "createModel",
      params: {
        modelName: `Obsidian-basic${sourceExtension}${codeExtension}`,
        inOrderFields: classicFields,
        css: css,
        cardTemplates: [
          {
            Name: "Front / Back",
            Front: front,
            Back: back,
          },
        ],
      },
    };

    const obsidianBasicReversed = {
      action: "createModel",
      params: {
        modelName: `Obsidian-basic-reversed${sourceExtension}${codeExtension}`,
        inOrderFields: classicFields,
        css: css,
        cardTemplates: [
          {
            Name: "Front / Back",
            Front: front,
            Back: back,
          },
          {
            Name: "Back / Front",
            Front: frontReversed,
            Back: backReversed,
          },
        ],
      },
    };

    const obsidianSpaced = {
      action: "createModel",
      params: {
        modelName: `Obsidian-spaced${sourceExtension}${codeExtension}`,
        inOrderFields: promptFields,
        css: css,
        cardTemplates: [
          {
            Name: "Spaced",
            Front: prompt,
            Back: promptBack,
          },
        ],
      },
    };

    return [obsidianBasic, obsidianBasicReversed, obsidianSpaced];
  }

  public async requestPermission(): Promise<PermissionReply> {
    return await this.invoke("requestPermission");
  }
}
