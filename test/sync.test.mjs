// A whole sync against an in-memory Anki and vault.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  CardsService,
  FakeAnki,
  FakeVault,
  applyEdits,
  obsidian,
  settings,
  settle,
  sync,
} from "./helpers.mjs";

const A = 1234567890123;
const B = 1234567890124;
const deck = { "cards-deck": "Default" };
const { modalAnswer } = obsidian;

let anki;
beforeEach(() => {
  anki = new FakeAnki();
  modalAnswer.confirm = true;
  modalAnswer.asked.length = 0;
  console.info = console.log = console.error = () => {};
});

const basic = (front, back) => ({
  fields: { Front: `<p>${front}</p>`, Back: `<p>${back}</p>` },
});

test("a note without frontmatter gets its IDs and its deck", async () => {
  const vault = new FakeVault({ "a.md": "Q #card\nA\n\nQ2 :: A2" });
  const messages = await sync(vault);
  await settle();
  const [first, second] = [...anki.notes.keys()];
  assert.deepEqual(messages, ["Inserted successfully 2/2 cards."]);
  assert.equal(
    vault.files.get("a.md"),
    `---\ncards-deck: Default\n---\nQ #card\nA\n^${first}\n\nQ2 :: A2\n^${second}\n`
  );
});

test("a second sync changes nothing", async () => {
  for (const options of [{}, { sourceSupport: true, inlineID: true }]) {
    anki = new FakeAnki();
    const vault = new FakeVault(
      {
        "a.md":
          "Q #card #x #x\nsee [[Other]]\n\nQ2 :: A2\n\nT #card/overlap\n- i\n",
      },
      { "a.md": { "cards-tags": ["Obsidian"] } }
    );
    await sync(vault, options);
    await settle();
    const before = vault.files.get("a.md");
    anki.log = [];
    assert.deepEqual(await sync(vault, options), [
      "Nothing to do. Everything is up to date",
    ]);
    await settle();
    assert.equal(vault.files.get("a.md"), before);
    for (const action of ["addNote", "updateNoteFields", "addTags"]) {
      assert.equal(anki.count(action), 0, action);
    }
  }
});

test("frontmatter tags are applied at the first sync", async () => {
  const vault = new FakeVault(
    { "a.md": "Q :: A\n" },
    { "a.md": { tags: ["topic"] } }
  );
  await sync(vault);
  assert.deepEqual([...anki.notes.values()][0].tags, ["topic", "obsidian"]);
});

test("switching to another note during a sync leaves that note alone", async () => {
  const vault = new FakeVault({ "a.md": "Q :: A\n", "b.md": "other\n" });
  const running = sync(vault);
  vault.active = vault.file("b.md");
  await running;
  await settle();
  assert.equal(vault.files.get("b.md"), "other\n");
  assert.match(vault.files.get("a.md"), /cards-deck/);
});

test("text typed during a sync is kept", async () => {
  const vault = new FakeVault(
    { "a.md": "Start\n\nQ :: A\n\nEnd\n" },
    { "a.md": deck }
  );
  anki.onAction = (action) => {
    if (action === "addNote") {
      vault.files.set("a.md", "Start, edited\n\nQ :: A\n\nEnd\n");
    }
  };
  await sync(vault);
  await settle();
  const [id] = anki.notes.keys();
  assert.equal(
    vault.files.get("a.md"),
    `Start, edited\n\nQ :: A\n^${id}\n\nEnd\n`
  );
});

test("an ID that no longer has a place in the note is reported", async () => {
  const vault = new FakeVault({ "a.md": "Q :: A\n" }, { "a.md": deck });
  anki.onAction = (action) => {
    if (action === "addNote") vault.files.set("a.md", "Rewritten\n");
  };
  const messages = await sync(vault);
  const [id] = anki.notes.keys();
  assert.equal(vault.files.get("a.md"), "Rewritten\n");
  assert.ok(messages.some((m) => m.includes(`^${id}`)));
});

test("IDs are reported when the note cannot be written", async () => {
  const vault = new FakeVault({ "a.md": "Q :: A\n" }, { "a.md": deck });
  vault.failWrites = true;
  const messages = await sync(vault);
  const [id] = anki.notes.keys();
  assert.ok(messages.some((m) => m.includes("disk full")));
  assert.ok(messages.some((m) => m.includes(`^${id}`)));
});

test("a duplicate does not keep the other cards from being added", async () => {
  anki.seed(A, basic("Q1", "old"));
  const vault = new FakeVault(
    { "a.md": "Q1 :: A1\nQ2 :: A2\n" },
    { "a.md": deck }
  );
  const messages = await sync(vault);
  await settle();
  const id = [...anki.notes.keys()].find((id) => id !== A);
  assert.equal(vault.files.get("a.md"), `Q1 :: A1\nQ2 :: A2\n^${id}\n`);
  assert.ok(messages.some((m) => m.includes("'Q1'") && /duplicate/.test(m)));
  assert.ok(messages.includes("Inserted successfully 1/2 cards."));
});

test("IDs of new cards are saved when a later step fails", async () => {
  for (const action of ["cardsInfo", "changeDeck", "updateNoteFields"]) {
    anki = new FakeAnki();
    anki.seed(A, { ...basic("Q1", "old"), deck: "Elsewhere" });
    anki.failing.add(action);
    const vault = new FakeVault(
      { "a.md": `Q1 :: A1\n^${A}\nQ2 :: A2\n` },
      { "a.md": deck }
    );
    const messages = await sync(vault, { sourceSupport: false });
    await settle();
    const id = [...anki.notes.keys()].find((id) => id !== A);
    assert.equal(
      vault.files.get("a.md"),
      `Q1 :: A1\n^${A}\nQ2 :: A2\n^${id}\n`,
      action
    );
    assert.ok(
      messages.some((m) => m.startsWith("Error")),
      action
    );
  }
});

test("only one sync runs at a time", async () => {
  const vault = new FakeVault(
    { "a.md": "Q :: A\n", "b.md": "Q2 :: A2\n" },
    { "a.md": deck, "b.md": deck }
  );
  const service = new CardsService(vault.app, settings());
  const [, second] = await Promise.all([
    service.execute(vault.file("a.md")),
    service.execute(vault.file("b.md")),
  ]);
  await settle();
  assert.deepEqual(second, ["Error: Another sync is still running."]);
  assert.equal(anki.notes.size, 1);
  assert.equal(vault.files.get("b.md"), "Q2 :: A2\n");
  // and the next one works again
  assert.deepEqual(await service.execute(vault.file("b.md")), [
    "Inserted successfully 1/1 cards.",
  ]);
});

test("updates change fields and tags in place", async () => {
  anki.seed(A, { ...basic("Q", "old"), tags: ["OBSIDIAN", "gone"] });
  const vault = new FakeVault(
    { "a.md": `Q :: new #topic\n^${A}\n` },
    { "a.md": deck }
  );
  assert.deepEqual(await sync(vault), ["Updated successfully 1/1 cards."]);
  await settle();
  const note = anki.notes.get(A);
  assert.equal(note.fields.Back.value, "<p>new</p>");
  assert.deepEqual(note.tags, ["OBSIDIAN", "topic"]);
});

test("tags that Anki sets itself are kept", async () => {
  anki.seed(A, {
    ...basic("Q", "old"),
    tags: ["obsidian", "Leech", "marked", "gone"],
  });
  const vault = new FakeVault(
    { "a.md": `Q :: new\n^${A}\n` },
    { "a.md": deck }
  );
  assert.deepEqual(await sync(vault), ["Updated successfully 1/1 cards."]);
  await settle();
  assert.deepEqual(anki.notes.get(A).tags, ["obsidian", "Leech", "marked"]);

  // They are no reason to update a card either
  assert.deepEqual(await sync(vault), [
    "Nothing to do. Everything is up to date",
  ]);
});

test("a failed update is reported for its card", async () => {
  anki.seed(A, basic("Q", "old"));
  anki.failing.add("updateNoteFields");
  const vault = new FakeVault(
    { "a.md": `Q :: new\n^${A}\n` },
    { "a.md": deck }
  );
  const messages = await sync(vault);
  assert.ok(messages.some((m) => m.includes("Could not update 'Q'")));
  assert.ok(messages.includes("Updated successfully 0/1 cards."));
});

test("an update does not move an unrelated card", async () => {
  anki.seed(A, basic("Q", "old"));
  // Card IDs and note IDs are both timestamps, so they can coincide
  anki.seed(B, { ...basic("X", "Y"), deck: "Other", cards: [A] });
  const vault = new FakeVault(
    { "a.md": `Q :: new\n^${A}\n` },
    { "a.md": deck }
  );
  await sync(vault);
  await settle();
  assert.equal(anki.notes.get(B).deck, "Other");
});

test("cards follow the deck of the note", async () => {
  anki.seed(A, { ...basic("Q", "A"), deck: "Old" });
  const vault = new FakeVault({ "a.md": `Q :: A\n^${A}\n` }, { "a.md": deck });
  assert.deepEqual(await sync(vault), ["Cards moved in new deck"]);
  assert.equal(anki.notes.get(A).deck, "Default");
});

test("a deleted card is removed after confirmation only", async () => {
  const file = `Q :: A\n^${A}\n\n^${B}\n\nEnd\n`;
  anki.seed(A, basic("Q", "A"));
  anki.seed(B, basic("Gone", "x"));
  const vault = new FakeVault({ "a.md": file }, { "a.md": deck });

  modalAnswer.confirm = false;
  await sync(vault);
  await settle();
  assert.deepEqual(modalAnswer.asked, [[{ id: B, front: "Gone" }]]);
  assert.equal(anki.notes.size, 2);
  assert.equal(vault.files.get("a.md"), file);

  modalAnswer.confirm = true;
  await sync(vault);
  await settle();
  assert.deepEqual([...anki.notes.keys()], [A]);
  assert.equal(vault.files.get("a.md"), `Q :: A\n^${A}\n\nEnd\n`);
});

test("cards that share an ID do not overwrite each other", async () => {
  anki.seed(A, basic("Q", "A"));
  const vault = new FakeVault(
    { "a.md": `Q :: A\n^${A}\n\nCopy :: B\n^${A}\n` },
    { "a.md": deck }
  );
  const messages = await sync(vault);
  await settle();
  assert.equal(anki.notes.get(A).fields.Front.value, "<p>Q</p>");
  assert.match(messages[0], /2 cards share the ID .*'Q', 'Copy'/);
});

test("a card whose note type lacks its fields is left alone", async () => {
  anki.seed(A, { fields: { Text: "x", "Back Extra": "", Other: "" } });
  const vault = new FakeVault({ "a.md": `Q :: A\n^${A}\n` }, { "a.md": deck });
  await sync(vault);
  assert.equal(anki.count("updateNoteFields"), 0);
});

test("a missing image does not swap the others", async () => {
  const vault = new FakeVault(
    { "a.md": "Q #card\n![[gone.png]] ![[dir/b.png]] ![[50%.png]]\n" },
    { "a.md": deck }
  );
  vault.binaries["dir/b.png"] = new TextEncoder().encode("b");
  vault.binaries["50%.png"] = new TextEncoder().encode("c");
  const messages = await sync(vault);
  await settle();
  assert.deepEqual(
    [...anki.media],
    [
      ["dir__b.png", btoa("b")],
      ["50%.png", btoa("c")],
    ]
  );
  assert.ok(messages.some((m) => m.includes("gone.png")));
});

test("nothing is touched when Anki does not answer", async () => {
  anki.failing.add("version");
  const vault = new FakeVault({ "a.md": "Q :: A\n" });
  assert.match((await sync(vault))[0], /Anki must be open/);
  await settle();
  assert.equal(vault.files.get("a.md"), "Q :: A\n");
});

test("applyEdits moves edits along with unchanged text", () => {
  const insert = (offset) => ({ offset, remove: 0, insert: "#" });
  const run = (original, current, ...edits) => {
    const { text, failed } = applyEdits(original, current, edits);
    return [text, failed.length];
  };
  assert.deepEqual(run("abc", "abc", insert(0), insert(3)), ["#abc#", 0]);
  assert.deepEqual(run("ab\ncd\n", "XXab\ncd\n", insert(2)), [
    "XXab#\ncd\n",
    0,
  ]);
  assert.deepEqual(run("ab\n", "ab\nmore\n", insert(3)), ["ab\n#more\n", 0]);
  assert.deepEqual(run("ab\ncd\n", "aXb\ncd\n", insert(1)), ["aXb\ncd\n", 1]);
  // Same offset: in the order given
  assert.deepEqual(
    applyEdits("ab", "ab", [
      { offset: 1, remove: 0, insert: "1" },
      { offset: 1, remove: 0, insert: "2" },
      { offset: 1, remove: 1, insert: "" },
    ]).text,
    "a12"
  );
});
