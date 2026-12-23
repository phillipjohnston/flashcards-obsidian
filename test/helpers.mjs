import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const {
  CardsService,
  Parser,
  Regex,
  applyEdits,
  fencedCodeRanges,
  frontmatterLength,
  obsidian,
} = require("./build/bundle.cjs");

export const settings = (overrides = {}) => ({
  contextAwareMode: false,
  sourceSupport: false,
  codeHighlightSupport: false,
  inlineID: false,
  contextSeparator: " > ",
  deck: "Default",
  flashcardsTag: "card",
  inlineSeparator: "::",
  inlineSeparatorReverse: ":::",
  defaultAnkiTag: "obsidian",
  ankiConnectPermission: false,
  includeGlobalTags: true,
  overlapModelName: "Cloze (Modern Overlapping)",
  overlapDefaults: "3,0,false,true,false",
  overlapAskAll: true,
  autoStartAnki: false,
  confirmBeforeDelete: true,
  ...overrides,
});

const parser = (overrides) => {
  const s = settings(overrides);
  return new Parser(new Regex(s), s);
};

export const parse = (file, overrides = {}) =>
  parser(overrides).generateFlashcards(file, "Deck", "Vault", "Note");

/** The file without its orphaned IDs, and what those IDs are. */
export const removeOrphans = (file, overrides = {}) => {
  const orphans = parser(overrides).getOrphanIds(file, parse(file, overrides));
  let result = file;
  for (const { offset, length } of [...orphans].reverse()) {
    result = result.slice(0, offset) + result.slice(offset + length);
  }
  return { ids: orphans.map((o) => o.id), file: result };
};

/**
 * An in-memory AnkiConnect behind XMLHttpRequest, so nothing reaches a real
 * Anki. It follows AnkiConnect's documented behaviour: addNotes is all or
 * nothing, multi reports failures per item, and changeDeck takes card IDs.
 */
export class FakeAnki {
  constructor() {
    this.notes = new Map();
    this.nextId = 1700000000000;
    this.failing = new Set(); // actions that fail
    this.log = [];
    this.media = new Map();
    this.onAction = undefined; // hook run before each action
    const anki = this;
    globalThis.XMLHttpRequest = class {
      constructor() {
        this.listeners = {};
      }
      addEventListener(name, fn) {
        this.listeners[name] = fn;
      }
      open() {}
      send(body) {
        setTimeout(async () => {
          const reply = await anki.handle(JSON.parse(body));
          this.responseText = JSON.stringify(reply);
          this.listeners.load();
        }, 1);
      }
    };
  }

  seed(id, { fields, tags = ["obsidian"], deck = "Default", cards }) {
    this.notes.set(id, {
      noteId: id,
      tags,
      fields: Object.fromEntries(
        Object.entries(fields).map(([k, value], order) => [k, { value, order }])
      ),
      cards: cards ?? [id + 500],
      deck,
    });
  }

  async handle({ action, version = 4, params = {} }) {
    try {
      await this.onAction?.(action, params);
      this.log.push({ action, params });
      if (this.failing.has(action)) throw new Error(`${action} failed`);
      const result = await this.run(action, params);
      return version <= 4
        ? (result ?? null)
        : { result: result ?? null, error: null };
    } catch (e) {
      return { result: null, error: e.message };
    }
  }

  addNote(note) {
    const first = Object.values(note.fields)[0];
    for (const n of this.notes.values()) {
      if (Object.values(n.fields)[0].value === first) {
        throw new Error("cannot create note because it is a duplicate");
      }
    }
    const id = this.nextId++;
    this.seed(id, {
      fields: note.fields,
      tags: note.tags,
      deck: note.deckName,
    });
    return id;
  }

  async run(action, p) {
    switch (action) {
      case "version":
        return 6;
      case "multi": {
        const results = [];
        for (const a of p.actions) results.push(await this.handle(a));
        return results;
      }
      case "addNote":
        return this.addNote(p.note);
      case "addNotes": {
        const before = new Map(this.notes);
        try {
          return p.notes.map((n) => this.addNote(n));
        } catch (e) {
          this.notes = before;
          throw e;
        }
      }
      case "notesInfo":
        return p.notes.map((id) => this.notes.get(id) ?? {});
      case "cardsInfo":
        return p.cards.map((cardId) => {
          const note = [...this.notes.values()].find((n) =>
            n.cards.includes(cardId)
          );
          return note ? { cardId, deckName: note.deck } : {};
        });
      case "updateNoteFields": {
        const note = this.notes.get(p.note.id);
        if (!note) throw new Error(`Note was not found: ${p.note.id}`);
        for (const [k, v] of Object.entries(p.note.fields)) {
          if (note.fields[k]) note.fields[k].value = v;
        }
        return null;
      }
      case "addTags":
        for (const id of p.notes) {
          const note = this.notes.get(id);
          if (note) note.tags = [...new Set([...note.tags, p.tags])];
        }
        return null;
      case "removeTags":
        for (const id of p.notes) {
          const note = this.notes.get(id);
          if (note) note.tags = note.tags.filter((t) => t !== p.tags);
        }
        return null;
      case "changeDeck":
        for (const note of this.notes.values()) {
          if (note.cards.some((c) => p.cards.includes(c))) note.deck = p.deck;
        }
        return null;
      case "deleteNotes":
        for (const id of p.notes) this.notes.delete(id);
        return null;
      case "storeMediaFile":
        this.media.set(p.filename, p.data);
        return p.filename;
      default:
        return null;
    }
  }

  count(action) {
    return this.log.filter((l) => l.action === action).length;
  }
}

/** A vault holding notes by path, with just enough of the Obsidian app. */
export class FakeVault {
  constructor(files, frontmatter = {}) {
    this.files = new Map(Object.entries(files));
    this.frontmatter = frontmatter;
    this.binaries = {};
    this.failWrites = false;
    this.active = this.file(Object.keys(files)[0]);
    const delay = () => new Promise((r) => setTimeout(r, 2));
    const write = (file, data) => {
      if (this.failWrites) throw new Error("disk full");
      this.files.set(file.path, data);
    };
    this.app = {
      workspace: { getActiveFile: () => this.active },
      metadataCache: {
        getFileCache: (f) => ({ frontmatter: this.frontmatter[f.path] }),
        getFirstLinkpathDest: (p) => (p in this.binaries ? { path: p } : null),
      },
      vault: {
        adapter: new obsidian.FileSystemAdapter(),
        getName: () => "Vault",
        read: async (f) => {
          await delay();
          return this.files.get(f.path);
        },
        readBinary: async (f) => this.binaries[f.path],
        modify: async (f, data) => {
          await delay();
          write(f, data);
        },
        process: async (f, fn) => {
          await delay();
          const data = fn(this.files.get(f.path));
          write(f, data);
          return data;
        },
      },
      fileManager: {
        // Obsidian rewrites the YAML; a trailing comment is enough to see it.
        processFrontMatter: async (f, fn) => {
          const data = this.files.get(f.path);
          await delay();
          const fm = { ...(this.frontmatter[f.path] ?? {}) };
          fn(fm);
          this.frontmatter[f.path] = fm;
          const body = data.replace(/^---\n[\s\S]*?\n---\n/, "");
          const yaml = Object.entries(fm).map(([k, v]) => `${k}: ${v}\n`);
          write(f, `---\n${yaml.join("")}---\n${body}`);
        },
      },
    };
  }

  file(path) {
    return { path, basename: path.replace(/\.md$/, "") };
  }
}

globalThis.window ??= { btoa };

export const sync = (vault, overrides, path) =>
  new CardsService(vault.app, settings(overrides)).execute(
    path ? vault.file(path) : vault.active
  );

/** Let work that was started but not awaited finish. */
export const settle = () => new Promise((r) => setTimeout(r, 60));
