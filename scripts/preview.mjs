// renders real tui frames to an html page, to see the design without a terminal
// usage: node scripts/preview.mjs > preview.html
import { fileURLToPath } from "node:url";
import { loadSpec } from "../src/spec.js";
import { createState, update, render, parseKeys, paintLine } from "../src/tui.js";

const hex = (n) => {
  if (n < 16) return ["#000", "#800", "#080", "#880", "#008", "#808", "#088", "#c0c0c0", "#808080", "#f00", "#0f0", "#ff0", "#00f", "#f0f", "#0ff", "#fff"][n];
  if (n > 231) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const c = n - 16, lv = (x) => (x ? 55 + x * 40 : 0);
  return `rgb(${lv(Math.floor(c / 36))},${lv(Math.floor(c / 6) % 6)},${lv(c % 6)})`;
};
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const FG = "#c9d1d9", BG = "#0d1117";

function toHtml(ansi) {
  let out = "", st = {};
  for (const part of ansi.split(/(\x1b\[[0-9;]*m)/)) {
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (!m) {
      if (!part) continue;
      let fg = st.fg ?? FG, bg = st.bg ?? "transparent";
      if (st.inv) [fg, bg] = [st.bg ?? BG, st.fg ?? FG];
      out += `<span style="color:${fg};background:${bg};${st.bold ? "font-weight:700" : ""}">${esc(part)}</span>`;
      continue;
    }
    const codes = m[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) st = {};
      else if (c === 1) st.bold = true;
      else if (c === 7) st.inv = true;
      else if (c === 38) (st.fg = hex(codes[i + 2])), (i += 2);
      else if (c === 48) (st.bg = hex(codes[i + 2])), (i += 2);
    }
  }
  return out;
}

async function frame(title, file, keys, cols, rows) {
  const st = createState((await loadSpec(fileURLToPath(new URL(file, import.meta.url)))).spec);
  for (const k of parseKeys(keys)) update(st, k);
  if (title.includes("copied")) st.toast = "copied GET /pet/findByStatus";
  const body = render(st, cols, rows).map((l) => toHtml(paintLine(l))).join("\n");
  return `<h2>${title}</h2><div class="term"><div class="dots"><i></i><i></i><i></i></div><pre>${body}</pre></div>`;
}

const pet = "../test/fixtures/petstore-full-v3.yaml";
const frames = [
  await frame("1. search. type and the list filters, the right side previews the selected endpoint", pet, "pet\x1b[B\x1b[B", 124, 30),
  await frame("2. enter opens the full endpoint", pet, "findbystatus\r", 124, 32),
  await frame("3. ctrl+t picks a tag", pet, "\x14", 124, 12),
  await frame("4. tag chip + copied toast", pet, "\x14\x1b[B\r\x1b[B", 124, 14),
  await frame("5. narrow terminal: the preview drops away", pet, "user", 72, 14),
  await frame("6. a spec with no descriptions (asp.net style)", "../test/fixtures/sample-aspnet.json", "article\r", 100, 26),
];

console.log(`<!doctype html><meta charset="utf-8"><title>swagger-lookup terminal ui</title>
<style>
body{background:#010409;color:#8b949e;font:14px system-ui,sans-serif;padding:24px;margin:0}
h1{color:#e6edf3;font-size:18px;margin:0 0 4px} p{margin:0 0 20px}
h2{font-size:13px;font-weight:500;margin:26px 0 8px;color:#8b949e}
.term{display:inline-block;background:${BG};border:1px solid #30363d;border-radius:10px;overflow:hidden;max-width:100%}
.dots{padding:10px 12px 2px}.dots i{display:inline-block;width:11px;height:11px;border-radius:50%;background:#30363d;margin-right:7px}
pre{margin:0;padding:8px 14px 14px;font:13px/1.45 ui-monospace,"SF Mono",Menlo,Consolas,monospace;color:${FG};overflow-x:auto}
</style>
<h1>swagger-lookup terminal ui</h1><p>these are real frames from the tui code, rendered to html. run <code>npx @dinesh-katariya/swagger-lookup &lt;spec&gt;</code> to open it.</p>
${frames.join("\n")}`);
