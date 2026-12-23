// Which ID belongs to which card, and where a new ID goes in the file.
import test from "node:test";
import assert from "node:assert/strict";
import {
  fencedCodeRanges,
  frontmatterLength,
  parse,
  removeOrphans,
} from "./helpers.mjs";

const A = 1234567890123;
const B = 1234567890124;
const inline = { inlineID: true };
const summary = (cards) =>
  cards.map((c) => [c.constructor.name, c.id, c.initialContent]);

test("an ID below a blank line is not taken by the card above it", () => {
  for (const settings of [{}, inline]) {
    const file = `Q :: A\n\n^${A}\n`;
    assert.deepEqual(summary(parse(file, settings)), [["Inlinecard", -1, "Q"]]);
    assert.deepEqual(removeOrphans(file, settings).ids, [A]);
  }
});

test("both ID placements of inline cards are read with either setting", () => {
  for (const settings of [{}, inline]) {
    assert.equal(parse(`Q :: A ^${A}\n`, settings)[0].id, A);
    assert.equal(parse(`Q :: A #t\n^${A}\n`, settings)[0].id, A);
  }
});

test("a new inline ID goes to the end of the line, not after a tag", () => {
  const [card] = parse("Q :: A #tag and more\nnext\n");
  assert.equal(card.endOffset, "Q :: A #tag and more".length);
});

test("spaced cards accept nested tags, and need the tag at the end", () => {
  const file = "Prompt #card/spaced #topic/sub_a\nnext\n";
  const [card] = parse(file);
  assert.deepEqual(card.tags, ["topic::sub_a", "obsidian"]);
  assert.equal(card.endOffset, file.indexOf("next"));
  assert.equal(parse("Prompt #card/spaced and more\n").length, 0);
  assert.equal(parse(`Prompt #card/spaced ^${A}\n`)[0].id, A);
});

test("a link to another card's block is not this card's ID", () => {
  const [answer] = parse(`Q #card\nsee [[Other#^${A}]] too\n^${B}\n`);
  assert.equal(answer.id, B);
  assert.match(answer.fields.Back, /too/);
  const [question] = parse(`As in [[Other#^${A}]] #card\nA\n`);
  assert.equal(question.id, -1);
});

test("a question does not include the card or the ID above it", () => {
  const file = `Q1 :: A1\n^${A}\nQ2 #card\nA2\n`;
  assert.deepEqual(summary(parse(file)), [
    ["Inlinecard", A, "Q1"],
    ["Flashcard", -1, "Q2"],
  ]);
});

test("frontmatter is not part of a question", () => {
  const file = "---\ncards-deck: Deck\n---\n# Q #card\nA\n";
  const [card] = parse(file);
  assert.equal(card.initialContent, "Q");
  assert.equal(card.endOffset, file.length);
  assert.equal(frontmatterLength(file), file.indexOf("\n# Q"));
  assert.equal(frontmatterLength("text\n---\na\n---\n"), 0);
});

test("a fenced code block in an answer may contain blank lines", () => {
  const file = "Q #card\n```c\nint a;\n\nint b;\n```\nafter\n\nother\n";
  const [card] = parse(file);
  assert.equal(card.endOffset, file.indexOf("\nother"));
  assert.match(card.fields.Back, /<code[^>]*>int a;\n\nint b;\n<\/code>/);
});

test("an ID that was written inside a fence is still found", () => {
  const file = `Q #card\n\`\`\`c\nint a;\n^${A}\n\nint b;\n\`\`\`\n`;
  assert.equal(parse(file)[0].id, A);
});

test("cards and orphaned IDs in fenced code are ignored", () => {
  const file = `\`\`\`md\nQ #card\nA\n\nP #card/spaced\na :: b\nT #card/overlap\n- x\n\n^${A}\n\`\`\`\nReal #card\nA\n`;
  const cards = parse(file);
  assert.equal(cards.length, 1);
  assert.match(cards[0].initialContent, /Real$/);
  assert.match(cards[0].initialContent, /Q #card/); // text is unmasked again
  assert.deepEqual(removeOrphans(file).ids, []);
});

test("an unclosed fence does not hide the rest of the file", () => {
  assert.deepEqual(fencedCodeRanges("```\nQ #card\nA\n"), []);
  assert.deepEqual(fencedCodeRanges("~~~\n```\n~~~\n"), [
    { start: 0, end: 11 },
  ]);
});

test("a separator inside a tagged card does not make a second card", () => {
  for (const settings of [{}, inline]) {
    const file = `Q #card\nuse std::string\n^${A}\n`;
    assert.deepEqual(summary(parse(file, settings)), [["Flashcard", A, "Q"]]);
    const list = `T #card/overlap ^${A}\n- a :: b\n`;
    assert.deepEqual(summary(parse(list, settings)), [["Overlapcard", A, "T"]]);
  }
});

test("a nested card synced by an earlier version shows up as a shared ID", () => {
  for (const file of [
    `Q #card\na :: b ^${A}\n^${B}\n`,
    `Q #card\na :: b\n^${A}\n^${B}\n`,
  ]) {
    assert.deepEqual(
      parse(file).map((c) => c.id),
      [A, A]
    );
  }
});

test("a tagged card next to an overlap card leaves it alone", () => {
  const overlap = `- T #card/overlap ^${A}\n\t- a\n\t- b\n`;
  assert.deepEqual(summary(parse(`Q #card\nA\n${overlap}`)), [
    ["Flashcard", -1, "Q"],
    ["Overlapcard", A, "T"],
  ]);
  assert.deepEqual(summary(parse(`${overlap}Q #card\nA\n`)), [
    ["Overlapcard", A, "T"],
    ["Flashcard", -1, "Q"],
  ]);
});

test("an ID is not orphaned while a card uses it", () => {
  // The answer was removed, or the card moved and left a copy of its ID.
  assert.deepEqual(removeOrphans(`Q #card\n\n^${A}\n`).ids, []);
  assert.deepEqual(removeOrphans(`Q #card\nA\n^${A}\n\n\n^${A}\n`).ids, []);
});

test("removing an orphaned ID keeps links to it and the next indentation", () => {
  const file = `See [[#^${A}]]\n\n^${A}\n\n\t- nested\n`;
  assert.deepEqual(removeOrphans(file), {
    ids: [A],
    file: `See [[#^${A}]]\n\n\t- nested\n`,
  });
});

test("a separator in a tagged question or title does not make a second card", () => {
  for (const settings of [{}, inline]) {
    const kinds = (file) =>
      parse(file, settings).map((c) => [c.constructor.name, c.id]);
    assert.deepEqual(kinds("What is std::move? #card\nA cast\n"), [
      ["Flashcard", -1],
    ]);
    assert.deepEqual(kinds(`On a::b #card/spaced\n^${A}\n`), [
      ["Spacedcard", A],
    ]);
    assert.deepEqual(kinds(`On a::b #card/overlap ^${A}\n- x\n`), [
      ["Overlapcard", A],
    ]);
    // An inline card above the question is still a card
    assert.deepEqual(kinds("Q :: A\nTitle #card\nA\n"), [
      ["Inlinecard", -1],
      ["Flashcard", -1],
    ]);
  }
});
