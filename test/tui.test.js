import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSpec } from "../src/spec.js";
import { createState, update, render, parseKeys, selected, paintLine } from "../src/tui.js";
import { fit, width, wrap } from "../src/pretty.js";

const fx = (f) => path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", f);
const state = async (f = "petstore-full-v3.yaml") => createState((await loadSpec(fx(f))).spec);
const type = (st, text) => parseKeys(text).map((k) => update(st, k));
const plain = (line) => (line.parts ? line.parts.flatMap((p) => p.segs) : line.segs).map(([t]) => t).join("");
const screen = (st, cols = 120, rows = 30) => render(st, cols, rows).map(plain);

test("keys are parsed from raw terminal input", () => {
  assert.deepEqual(parseKeys("ab"), [{ c: "a" }, { c: "b" }]);
  assert.deepEqual(parseKeys("\x1b[A\x1b[B\x1bOA\x1b[5~\x1b[6~\x1b[H\x1b[F"), ["up", "down", "up", "pageup", "pagedown", "home", "end"].map((n) => ({ n })));
  assert.deepEqual(parseKeys("\x1b"), [{ n: "escape" }]);
  assert.deepEqual(parseKeys("\r\x7f\x03\x14"), [{ n: "enter" }, { n: "backspace" }, { n: "ctrl+c" }, { n: "ctrl+t" }]);
  assert.deepEqual(parseKeys("é✓"), [{ c: "é" }, { c: "✓" }]);
});

test("every frame is exactly the size of the terminal", async () => {
  const st = await state();
  for (const [cols, rows] of [[120, 30], [80, 24], [44, 9], [200, 50], [30, 5]]) {
    for (const keys of ["", "pet", "\r", "\x1b", "\x14", "us"]) {
      type(st, keys);
      const lines = screen(st, cols, rows);
      assert.equal(lines.length, rows, `${cols}x${rows} after ${JSON.stringify(keys)}`);
      for (const l of lines) assert.equal([...l].length, cols, `${cols}x${rows} after ${JSON.stringify(keys)}: "${l}"`);
    }
    type(st, "\x1b\x1b");
    update(st, { n: "ctrl+u" });
    st.mode = "list";
    st.tag = null;
  }
});

test("typing filters, arrows move, enter opens, esc goes back then quits", async () => {
  const st = await state();
  assert.equal(st.results.length, 19);
  type(st, "findby");
  assert.deepEqual(st.results.map((o) => o.path), ["/pet/findByTags", "/pet/findByStatus"]);
  type(st, "\x1b[B\x1b[B\x1b[B");
  assert.equal(selected(st).path, "/pet/findByStatus", "selection stops at the end");

  let lines = screen(st);
  assert.match(lines[1], /› findby/);
  assert.match(lines[1], /2 of 19/);
  assert.ok(lines.some((l) => l.includes("GET    /pet/findByStatus") && l.includes("│")), "list and preview side by side");
  assert.ok(lines.some((l) => l.includes("parameters")), "preview shows the selected endpoint");

  type(st, "\r");
  assert.equal(st.mode, "detail");
  lines = screen(st);
  assert.ok(lines.some((l) => l.includes(" GET  /pet/findByStatus")));
  assert.ok(lines.some((l) => /status\s+query\s+string\s+required/.test(l)));
  assert.ok(lines.some((l) => /200\s+successful operation/.test(l)));
  assert.ok(lines.some((l) => /photoUrls\s+string\[\]\s+required/.test(l)), "schema fields with required marks");

  assert.equal(type(st, "p")[0], undefined);
  assert.equal(selected(st).path, "/pet/findByTags");
  assert.deepEqual(type(st, "y"), ["copy"]);
  type(st, "\x1b");
  assert.equal(st.mode, "list");
  assert.deepEqual(type(st, "\x1b"), [undefined], "first esc clears the search");
  assert.equal(st.query, "");
  assert.deepEqual(type(st, "\x1b"), ["quit"]);
});

test("tag picker filters the list", async () => {
  const st = await state();
  type(st, "\x14");
  assert.equal(st.mode, "tags");
  assert.ok(screen(st).some((l) => /all endpoints\s+19/.test(l)));
  type(st, "sto\x1b[B\r");
  assert.equal(st.tag, "store");
  assert.equal(st.results.length, 4);
  assert.ok(screen(st)[1].includes(" store "));
  type(st, "\x1b");
  assert.equal(st.tag, null);
  assert.equal(st.results.length, 19);
});

test("narrow terminals drop the preview, long lists scroll, no results is friendly", async () => {
  const st = await state();
  const narrow = screen(st, 70, 12);
  assert.ok(!narrow.some((l) => l.includes("│")));
  for (let i = 0; i < 18; i++) update(st, { n: "down" });
  const lines = screen(st, 70, 12);
  assert.ok(lines.some((l) => l.includes(selected(st).path)), "selected row stays on screen");
  type(st, "zzzz");
  assert.ok(screen(st).some((l) => l.includes("nothing matches")));
  assert.equal(update(st, { n: "enter" }), undefined);
  assert.equal(st.mode, "list");
});

test("works on a spec with no descriptions and on swagger 2.0", async () => {
  for (const f of ["sample-aspnet.json", "form-v2.json", "edge-v31.yaml"]) {
    const st = await state(f);
    for (let i = 0; i < st.results.length; i++) {
      st.sel = i;
      st.mode = "detail";
      const lines = screen(st, 100, 40);
      assert.ok(lines.some((l) => l.includes(st.results[i].path)));
    }
  }
  const st = await state("sample-aspnet.json");
  type(st, "\r");
  assert.ok(screen(st).some((l) => l.includes("no description in the spec")));
  assert.ok(screen(st).some((l) => /related\s+→ Article\[\]|related\s+Article\[\]/.test(l)), "self reference does not loop");
});

test("painting adds color but never changes the text", async () => {
  const st = await state();
  for (const line of render(st, 120, 30)) {
    assert.equal(paintLine(line).replace(/\x1b\[[0-9;]*m/g, ""), plain(line));
  }
  assert.equal(width(fit([["hello world"]], 5)), 5);
  assert.equal(fit([["hello world"]], 5)[0][0], "hell…");
  assert.deepEqual(wrap("one two three", 7), ["one two", "three"]);
});
