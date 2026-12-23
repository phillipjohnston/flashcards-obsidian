import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "./helpers.mjs";

const inline = { inlineID: true };
const summary = (cards) =>
  cards.map((c) => [c.constructor.name, c.id, Object.values(c.fields)[0]]);

test("a tagged paragraph becomes a basic card", () => {
  const file = "Question #card #topic/sub\nAnswer\nmore\n";
  const [card, ...rest] = parse(file);
  assert.equal(rest.length, 0);
  assert.deepEqual(card.fields, {
    Front: "<p>Question</p>",
    Back: "<p>Answer<br />\nmore</p>",
  });
  assert.deepEqual(card.tags, ["topic::sub", "obsidian"]);
  assert.equal(card.modelName, "Obsidian-basic");
  assert.equal(card.endOffset, file.length);
  assert.equal(card.inserted, false);
});

test("reversed tags select the reversed model", () => {
  for (const tag of ["#card-reverse", "#card/reverse"]) {
    const [card] = parse(`Q ${tag}\nA\n`);
    assert.equal(card.modelName, "Obsidian-basic-reversed");
    assert.equal(card.reversed, true);
  }
});

test("an ID below the answer is read back", () => {
  const [card] = parse("Q #card\nA\n^1234567890123\n");
  assert.equal(card.id, 1234567890123);
  assert.equal(card.inserted, true);
});

test("an answer ends at the first blank line", () => {
  const [card] = parse("Q #card\nA\n\nNot part of it\n");
  assert.equal(card.fields.Back, "<p>A</p>");
});

test("consecutive cards with IDs stay separate", () => {
  const file = "Q1 #card\nA1\n^1234567890123\nQ2 #card\nA2\n^1234567890124\n";
  assert.deepEqual(summary(parse(file)), [
    ["Flashcard", 1234567890123, "<p>Q1</p>"],
    ["Flashcard", 1234567890124, "<p>Q2</p>"],
  ]);
});

test("inline cards, with the ID on the next line or on the same line", () => {
  assert.deepEqual(summary(parse("Q :: A\n^1234567890123\n")), [
    ["Inlinecard", 1234567890123, "<p>Q</p>"],
  ]);
  assert.deepEqual(summary(parse("- Q :: A ^1234567890123\n", inline)), [
    ["Inlinecard", 1234567890123, "<p>Q</p>"],
  ]);
  // Notes written before the setting changed keep the ID below the card.
  assert.deepEqual(summary(parse("Q :: A\n^1234567890123\n", inline)), [
    ["Inlinecard", 1234567890123, "<p>Q</p>"],
  ]);
});

test("inline reversed cards and tags", () => {
  const [card] = parse("Q ::: A #x\n");
  assert.equal(card.reversed, true);
  assert.deepEqual(card.tags, ["x", "obsidian"]);
  assert.equal(card.fields.Back, "<p>A</p>");
});

test("custom separators, reversed longest first", () => {
  const s = { inlineSeparator: ":::", inlineSeparatorReverse: "<::" };
  assert.equal(parse("Q ::: A\n", s)[0].reversed, false);
  assert.equal(parse("Q <:: A\n", s)[0].reversed, true);
  assert.equal(parse("std::string\n", s).length, 0);
});

test("spaced cards keep only a prompt", () => {
  const [card] = parse("Prompt #card/spaced\n^1234567890123\n");
  assert.deepEqual(card.fields, { Prompt: "<p>Prompt</p>" });
  assert.equal(card.id, 1234567890123);
});

test("context mode prepends the ancestor headings", () => {
  const [card] = parse("# One\n\n## Two\n\nQ #card\nA\n", {
    contextAwareMode: true,
  });
  assert.match(card.fields.Front, /One &gt; Two &gt; Q/);
});

test("overlapping cloze lists", () => {
  const file =
    "- Tenses #card/overlap %%overlap: 2,1%% ^1234567890123\n\t1. Past\n\t2. Present\n- Sibling\n";
  const [card, ...rest] = parse(file);
  assert.equal(rest.length, 0);
  assert.equal(card.id, 1234567890123);
  assert.equal(
    card.fields.Text,
    "<b>Tenses</b><br>1. {{c1::Past}}<br>2. {{c2::Present}}<br>{{c99::ask-all}}"
  );
  assert.equal(
    card.fields["Before|After|OnlyContext|RevealAll|InactiveHints"],
    "2,1,false,true,false"
  );
});

test("overlapping cloze plain lines, without ask-all, ID on the title line", () => {
  const file =
    "Blessing #card/overlap %%overlap: no-ask-all%%\nFirst line\nSecond line\n\nAfter\n";
  const [card] = parse(file);
  assert.equal(
    card.fields.Text,
    "<b>Blessing</b><br>{{c1::First line}}<br>{{c2::Second line}}"
  );
  assert.equal(card.endOffset, file.indexOf("\n"));
  assert.equal(card.getIdFormat().startsWith(" ^"), true);
});

test("math becomes MathJax delimiters and images become img tags", () => {
  const [card] = parse("Q #card\n$x_1$ ![[dir/a.png]]\n");
  assert.equal(card.fields.Back, "<p>\\(x_1\\) <img src='dir__a.png'></p>");
  assert.deepEqual(card.mediaNames, ["dir/a.png"]);
});

test("audio in the question is uploaded too", () => {
  const [card] = parse("Say ![[q.mp3]] #card\n![[a.mp3]]\n");
  assert.deepEqual(card.mediaNames, ["q.mp3", "a.mp3"]);
});

test("separators with regex characters are saved escaped", () => {
  const s = { inlineSeparator: "\\|", inlineSeparatorReverse: "\\|\\|" };
  assert.equal(parse("Q | A\n", s)[0].reversed, false);
  assert.equal(parse("Q || A\n", s)[0].reversed, true);
});
