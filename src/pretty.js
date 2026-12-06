// human-readable rendering. a line is a list of [text, style] segments, so the same
// lines can be printed by the cli, drawn by the tui, or checked in tests.

import { stripControl } from "./spec.js";

const NO_COLOR = !!process.env.NO_COLOR;

// 256-color codes: they work in every terminal that has color at all
const SGR = {
  bold: "1",
  dim: "38;5;245",
  faint: "38;5;239",
  accent: "38;5;79",
  brand: "1;38;5;79",
  section: "1;38;5;79",
  type: "38;5;146",
  get: "38;5;114",
  post: "38;5;179",
  put: "38;5;110",
  del: "38;5;174",
  ok: "38;5;114",
  warn: "38;5;179",
  err: "38;5;174",
  "pill-get": "1;38;5;16;48;5;114",
  "pill-post": "1;38;5;16;48;5;179",
  "pill-put": "1;38;5;16;48;5;110",
  "pill-del": "1;38;5;16;48;5;174",
  "pill-dim": "1;38;5;16;48;5;245",
  chip: "38;5;16;48;5;79",
  key: "38;5;79",
  cursor: "7",
};
const SGR_PLAIN = { bold: "1", brand: "1", section: "1", cursor: "7", chip: "7" };
for (const k of Object.keys(SGR)) if (k.startsWith("pill-")) SGR_PLAIN[k] = "7";
const SELECTED_BG = "48;5;237";

/** segments -> one ansi string. `selected` gives the whole line a highlight. */
export function paint(segs, { color = true, selected = false } = {}) {
  // segment text comes from the spec: strip control characters, the only escapes written are our own
  if (!color) return segs.map(([t]) => stripControl(t)).join("");
  const table = NO_COLOR ? SGR_PLAIN : SGR;
  const bg = selected ? (NO_COLOR ? "7" : SELECTED_BG) : null;
  let out = "";
  for (const [text, style] of segs) {
    const codes = [table[style], style?.startsWith("pill-") || style === "chip" || style === "cursor" ? null : bg].filter(Boolean).join(";");
    const safe = stripControl(text);
    out += codes ? `\x1b[0;${codes}m${safe}` : `\x1b[0m${safe}`;
  }
  return out + "\x1b[0m";
}

// ---------- terminal column widths ----------

// combining marks, format characters (zero width space, joiners, ...) and variation selectors take no column
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const EMOJI = /^\p{Emoji_Presentation}$/u;
const ASCII = /^[\x20-\x7e]*$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** columns one code point takes in a terminal: 0 (control, combining, zero width), 1, or 2 (cjk, fullwidth, emoji) */
export function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0) || ZERO_WIDTH.test(ch)) return 0;
  if (cp < 0x1100) return 1;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || // hangul jamo
    (cp >= 0x2e80 && cp <= 0x303e) || // cjk radicals, punctuation
    (cp >= 0x3041 && cp <= 0x33ff) || // kana, cjk symbols
    (cp >= 0x3400 && cp <= 0x4dbf) || // cjk ext a
    (cp >= 0x4e00 && cp <= 0x9fff) || // cjk
    (cp >= 0xa000 && cp <= 0xa4cf) || // yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // hangul
    (cp >= 0xf900 && cp <= 0xfaff) || // cjk compatibility
    (cp >= 0xfe30 && cp <= 0xfe4f) || // cjk compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd) || // cjk ext b and later
    EMOJI.test(ch)
  ) {
    return 2;
  }
  return 1;
}

/**
 * columns one user-visible character (grapheme) takes. emoji sequences draw as one 2-column glyph:
 * ✔ + U+FE0F (emoji style), 👨‍👩‍👧 (zero width joiners), 🇩🇪 (flag pairs).
 */
function clusterWidth(g) {
  const w = charWidth(String.fromCodePoint(g.codePointAt(0)));
  if (w > 0 && /[‍️]|^\p{Regional_Indicator}{2}$/u.test(g)) return 2;
  return w;
}

const clusters = (s) => (ASCII.test(s) ? [...s] : [...graphemes.segment(s)].map((x) => x.segment));

export const strWidth = (s) => {
  const str = String(s);
  if (ASCII.test(str)) return str.length;
  let n = 0;
  for (const g of clusters(str)) n += clusterWidth(g);
  return n;
};

/** padEnd by terminal columns instead of code units */
const padTo = (s, n) => s + " ".repeat(Math.max(n - strWidth(s), 0));

export const width = (segs) => segs.reduce((n, [t]) => n + strWidth(t), 0);

/** cut or pad segments to exactly `w` columns */
export function fit(segs, w) {
  const out = [];
  let used = 0;
  for (const [text, style] of segs) {
    const tw = strWidth(text);
    if (used + tw > w) {
      let room = w - used - 1; // one column for the …
      if (room >= 0) {
        let cut = "";
        for (const g of clusters(text)) {
          const cw = clusterWidth(g);
          if (cw > room) break;
          cut += g;
          room -= cw;
        }
        // a wide character that didn't fit leaves a gap: fill it so the line stays exact
        out.push([cut + " ".repeat(room) + "…", style]);
      }
      return out;
    }
    out.push([text, style]);
    used += tw;
  }
  if (used < w) out.push([" ".repeat(w - used)]);
  return out;
}

// a word wider than the line (cjk text has no spaces, long urls) is cut into line-sized pieces
function pieces(word, w) {
  if (w < 1 || strWidth(word) <= w) return [word];
  const out = [];
  let cur = "", cw = 0;
  for (const g of clusters(word)) {
    const gw = clusterWidth(g);
    if (cur && cw + gw > w) {
      out.push(cur);
      cur = "";
      cw = 0;
    }
    cur += g;
    cw += gw;
  }
  if (cur) out.push(cur);
  return out;
}

export function wrap(text, w) {
  const lines = [];
  for (const para of String(text).split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean).flatMap((x) => pieces(x, w))) {
      if (line && strWidth(line) + 1 + strWidth(word) > w) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
  }
  return lines;
}

const METHOD = { GET: "get", POST: "post", PUT: "put", PATCH: "put", DELETE: "del" };
export const methodStyle = (m) => METHOD[m] || "dim";
const codeStyle = (c) => (/^2/.test(c) ? "ok" : /^[45]/.test(c) ? (c[0] === "4" ? "warn" : "err") : "dim");

// ---------- schemas ----------

function typeLabel(s) {
  if (!s || typeof s !== "object") return "any";
  if (s.$ref) return `→ ${s.$ref}`;
  const nullable = s.nullable || (Array.isArray(s.type) && s.type.includes("null"));
  let t;
  if (s.type === "array" || s.items) t = `${typeLabel(s.items)}[]`;
  else if (s["x-schema"]) t = s["x-schema"];
  else if (s.allOf?.length === 1) t = typeLabel(s.allOf[0]);
  else if (s.oneOf || s.anyOf || s.allOf) t = s.oneOf ? "one of" : s.anyOf ? "any of" : "all of";
  else if (Array.isArray(s.type)) t = s.type.filter((x) => x !== "null").join("|") || "any";
  else t = (s.type || (s.properties ? "object" : s.enum ? "enum" : "any")) + (s.format ? `(${s.format})` : "");
  return t + (nullable ? "?" : "");
}

function schemaRows(schema, indent, depth, rows) {
  let s = schema;
  while (s && (s.type === "array" || s.items) && s.items) s = s.items;
  if (!s || typeof s !== "object" || depth > 5) return;
  if (s.allOf) {
    for (const part of s.allOf) schemaRows(part, indent, depth, rows);
  }
  for (const k of ["oneOf", "anyOf"]) {
    for (const v of s[k] || []) {
      rows.push([[indent], ["| ", "faint"], [typeLabel(v), "type"]]);
      schemaRows(v, indent + "  ", depth + 1, rows);
    }
  }
  if (!s.properties) return;
  const names = Object.keys(s.properties);
  const pad = Math.min(Math.max(...names.map((n) => strWidth(n)), 4), 28);
  const required = new Set(Array.isArray(s.required) ? s.required : []);
  for (const name of names) {
    const p = s.properties[name] || {};
    const leaf = p.items && !p.enum ? p.items : p;
    const row = [[indent], [padTo(name, pad)], ["  "], [typeLabel(p), "type"]];
    if (required.has(name)) row.push(["  required", "accent"]);
    if (leaf.enum) row.push([`  ${leaf.enum.slice(0, 8).join(" | ")}${leaf.enum.length > 8 ? " | …" : ""}`, "dim"]);
    if (p.description) row.push([`  ${String(p.description).split("\n")[0]}`, "dim"]);
    rows.push(row);
    schemaRows(p, indent + "  ", depth + 1, rows);
  }
}

export function schemaLines(schema, indent = "") {
  const rows = [[[indent], [typeLabel(schema), "type"]]];
  const root = schema?.items && !schema.properties ? schema.items : schema;
  if (root?.enum) rows[0].push([`  ${root.enum.slice(0, 12).join(" | ")}`, "dim"]);
  schemaRows(schema, indent + "  ", 0, rows);
  return rows;
}

// ---------- endpoints ----------

const pickContent = (content) => {
  const types = Object.keys(content || {});
  const type = types.find((t) => t.includes("json")) || types[0];
  return type ? [type, content[type]] : [null, null];
};

const section = (title) => [[title, "section"]];

/** the full, readable view of one endpoint (takes the output of operationDetail) */
export function endpointLines(d, w = 80) {
  const L = [];
  L.push([[` ${d.method} `, `pill-${methodStyle(d.method)}`], [" "], [d.path, "bold"]]);
  const meta = [d.tag, d.operationId].filter(Boolean).join(" · ");
  if (meta || d.deprecated) L.push([[meta, "dim"], ...(d.deprecated ? [["  deprecated", "err"]] : [])]);

  const summary = d.summary || d.description;
  if (summary) {
    L.push([]);
    for (const line of wrap(summary, w).slice(0, 4)) L.push([[line]]);
    if (d.summary && d.description && d.description !== d.summary) {
      for (const line of wrap(d.description, w).slice(0, 6)) L.push([[line, "dim"]]);
    }
  } else {
    L.push([], [["no description in the spec", "faint"]]);
  }

  if (d.security?.length) {
    const names = d.security.map((o) => Object.keys(o).join(" + ") || "none").join(" or ");
    L.push([], [["auth  ", "dim"], [names]]);
  }

  if (d.parameters?.length) {
    L.push([], section("parameters"));
    const pad = Math.min(Math.max(...d.parameters.map((p) => strWidth(p.name || "")), 4), 28);
    for (const p of d.parameters) {
      const row = [[padTo(String(p.name || "?"), pad)], ["  "], [padTo(String(p.in || ""), 7), "dim"], [typeLabel(p.schema), "type"]];
      if (p.required) row.push(["  required", "accent"]);
      if (p.schema?.enum) row.push([`  ${p.schema.enum.slice(0, 8).join(" | ")}`, "dim"]);
      if (p.description) row.push([`  ${String(p.description).split("\n")[0]}`, "dim"]);
      L.push(row);
    }
  }

  if (d.requestBody) {
    const [type, media] = pickContent(d.requestBody.content);
    L.push([], [["request body", "section"], ...(type ? [[`  ${type}`, "dim"]] : []), ...(d.requestBody.required ? [["  required", "accent"]] : [])]);
    if (media?.schema) L.push(...schemaLines(media.schema));
  }

  const codes = Object.keys(d.responses || {});
  if (codes.length) {
    L.push([], section("responses"));
    for (const code of codes) {
      const r = d.responses[code] || {};
      const [, media] = pickContent(r.content);
      L.push([[code.padEnd(8), codeStyle(code)], [String(r.description || "").split("\n")[0], "dim"]]);
      if (media?.schema) L.push(...schemaLines(media.schema, "  "));
    }
  }

  if (d["x-note"]) L.push([], [[d["x-note"], "faint"]]);
  return L;
}
