// The HTML that ends up in the fields of an Anki note.
import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "./helpers.mjs";

const back = (answer, settings) =>
  parse(`Q #card\n${answer}\n`, settings)[0].fields.Back;
const items = (list) =>
  parse(`T #card/overlap %%overlap: no-ask-all%%\n${list}\n`)[0].fields.Text;

test("code is left as written", () => {
  assert.equal(
    back("`[[nodiscard]]` and `$A$B` and ``a ` $b$``"),
    "<p><code>[[nodiscard]]</code> and <code>$A$B</code> and <code>a ` $b$</code></p>"
  );
  assert.match(
    back("```bash\necho $A$B [[ -f x ]] ![[a.png]]\n```"),
    />echo \$A\$B \[\[ -f x \]\] !\[\[a\.png\]\]\n<\/code>/
  );
  const [card] = parse("Q #card\n`![[a.png]]` ![[b.png]]\n");
  assert.deepEqual(card.mediaNames, ["b.png"]);
});

test("math next to code is still converted", () => {
  assert.equal(back("`a` $x_1$"), "<p><code>a</code> \\(x_1\\)</p>");
});

test("asterisks in math do not become emphasis", () => {
  assert.equal(back("$a^*b^*$"), "<p>\\(a^*b^*\\)</p>");
  assert.equal(back("$$a^*b^*$$"), "<p>\\[a^*b^* \\]</p>");
});

test("amounts of money are not math", () => {
  assert.equal(back("costs $5 and $10"), "<p>costs $5 and $10</p>");
  assert.equal(
    back("costs $5 and $10, $x$"),
    "<p>costs $5 and $10, \\(x\\)</p>"
  );
  // Obsidian shows this as text, but existing cards have it as math
  assert.equal(back("$ x $"), "<p>\\( x \\)</p>");
});

test("several images on one line", () => {
  const [card] = parse(
    "Q #card\n![[a.png|100]] and ![[b.png]] ![](c%20d.png) ![](e (1).png)\n"
  );
  assert.deepEqual(card.mediaNames, ["a.png", "b.png", "c d.png", "e (1).png"]);
  assert.equal(
    card.fields.Back,
    "<p><img src='a.png'> and <img src='b.png'> <img src='c%20d.png'> <img src='e (1).png'></p>"
  );
});

test("unusual image names", () => {
  assert.equal(back("![[it's.png]]"), "<p><img src='it&#39;s.png'></p>");
  assert.deepEqual(parse("Q #card\n![](100%.png)\n")[0].mediaNames, [
    "100%.png",
  ]);
});

test("images on the web keep their address and are not uploaded", () => {
  const [card] = parse("Q #card\n![](https://example.com/a_b_c.png)\n");
  assert.deepEqual(card.mediaNames, []);
  assert.match(card.fields.Back, /src="https:\/\/example\.com\/a_b_c\.png"/);
});

test("audio in a folder refers to the uploaded file name", () => {
  const [card] = parse("Q #card\n![[dir/my_file_a.mp3]]\n");
  assert.equal(card.fields.Back, "<p>[sound:dir__my_file_a.mp3]</p>");
  assert.deepEqual(card.mediaNames, ["dir/my_file_a.mp3"]);
});

test("the -code note types are used only while the setting is on", () => {
  const model = (codeHighlightSupport) =>
    parse("Q #card\n`x`\n", { codeHighlightSupport })[0].modelName;
  assert.equal(model(true), "Obsidian-basic-code");
  assert.equal(model(false), "Obsidian-basic");
});

test("braces and :: in code do not end or split a cloze", () => {
  assert.equal(
    items("- $x^{2^{3}}$\n- `std::string`\n- {a}"),
    "<b>T</b><br>{{c1::\\(x^{2^{3}&#125;\\)}}<br>{{c2::<code>std:&#58;string</code>}}<br>{{c3::{a&#125;}}"
  );
});

test("hints and nested clozes in items are kept", () => {
  assert.equal(
    items("- Past::hint\n- a {{c5::b}}"),
    "<b>T</b><br>{{c1::Past::hint}}<br>{{c2::a {{c5::b}}}}"
  );
});
