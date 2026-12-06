// the interactive browser: type to filter, arrows to move, enter to read.
// state + update + render are pure so they can be tested without a terminal.
import { listOperations, operationDetail, searchOperations, apiInfo } from "./spec.js";
import { paint, fit, width, endpointLines, methodStyle } from "./pretty.js";

// ---------- state ----------

export function createState(spec) {
  const ops = listOperations(spec);
  const counts = new Map();
  for (const o of ops) counts.set(o.tag, (counts.get(o.tag) || 0) + 1);
  return {
    spec,
    ops,
    info: apiInfo(spec),
    tags: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
    mode: "list", // list | detail | tags
    query: "",
    tag: null,
    results: ops,
    sel: 0,
    top: 0,
    page: 10,
    scroll: 0,
    tagQuery: "",
    tagSel: 0,
    toast: "",
    cache: new Map(),
  };
}

function refresh(st) {
  st.results = st.query || st.tag ? searchOperations(st.ops, st.query, { tag: st.tag, limit: Infinity }) : st.ops;
  st.sel = 0;
  st.top = 0;
}

const visibleTags = (st) => {
  const q = st.tagQuery.toLowerCase();
  return [{ name: null, count: st.ops.length }, ...st.tags.filter((t) => t.name.toLowerCase().includes(q))];
};

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const dropWord = (s) => s.replace(/\s*\S+\s*$/, "");

/** apply one key. returns an effect for the caller: "quit" | "copy" | "reload" | undefined */
export function update(st, key) {
  st.toast = "";
  if (key.n === "ctrl+c") return "quit";
  const last = st.results.length - 1;

  if (st.mode === "detail") {
    const k = key.n || key.c;
    if (k === "escape" || k === "q" || k === "backspace" || k === "left") st.mode = "list";
    else if (k === "down" || k === "j") st.scroll++;
    // clamp here too: several keys can arrive in one chunk before render clamps
    else if (k === "up" || k === "k") st.scroll = Math.max(st.scroll - 1, 0);
    else if (k === "pagedown" || k === " ") st.scroll += st.page;
    else if (k === "pageup") st.scroll = Math.max(st.scroll - st.page, 0);
    else if (k === "home" || k === "g") st.scroll = 0;
    else if (k === "end" || k === "G") st.scroll = Infinity;
    else if (k === "n" || k === "right") (st.sel = clamp(st.sel + 1, 0, last)), (st.scroll = 0);
    else if (k === "p") (st.sel = clamp(st.sel - 1, 0, last)), (st.scroll = 0);
    else if (k === "y" || k === "ctrl+y") return "copy";
    return;
  }

  if (st.mode === "tags") {
    const list = visibleTags(st);
    if (key.n === "escape") st.mode = "list";
    else if (key.n === "enter") {
      st.tag = list[st.tagSel]?.name ?? null;
      st.mode = "list";
      refresh(st);
    } else if (key.n === "down") st.tagSel = clamp(st.tagSel + 1, 0, list.length - 1);
    else if (key.n === "up") st.tagSel = clamp(st.tagSel - 1, 0, list.length - 1);
    else if (key.n === "pagedown") st.tagSel = clamp(st.tagSel + st.page, 0, list.length - 1);
    else if (key.n === "pageup") st.tagSel = clamp(st.tagSel - st.page, 0, list.length - 1);
    else if (key.n === "backspace") (st.tagQuery = st.tagQuery.slice(0, -1)), (st.tagSel = 0);
    else if (key.c) (st.tagQuery += key.c), (st.tagSel = 0);
    return;
  }

  switch (key.n) {
    case "down": case "ctrl+n": st.sel = clamp(st.sel + 1, 0, last); return;
    case "up": case "ctrl+p": st.sel = clamp(st.sel - 1, 0, last); return;
    case "pagedown": st.sel = clamp(st.sel + st.page, 0, last); return;
    case "pageup": st.sel = clamp(st.sel - st.page, 0, last); return;
    case "home": st.sel = 0; return;
    case "end": st.sel = Math.max(last, 0); return;
    case "enter": if (st.results.length) (st.mode = "detail"), (st.scroll = 0); return;
    case "backspace": st.query = st.query.slice(0, -1); return refresh(st);
    case "ctrl+w": st.query = dropWord(st.query); return refresh(st);
    case "ctrl+u": st.query = ""; return refresh(st);
    case "ctrl+t": st.mode = "tags"; st.tagQuery = ""; st.tagSel = 0; return;
    case "ctrl+y": return st.results.length ? "copy" : undefined;
    case "ctrl+r": return "reload";
    case "escape":
      if (!st.query && !st.tag) return "quit";
      st.query = "";
      st.tag = null;
      return refresh(st);
  }
  if (key.c) {
    st.query += key.c;
    refresh(st);
  }
}

export const selected = (st) => st.results[st.sel];

// ---------- render ----------

function detailLines(st, o, w) {
  const id = `${o.method} ${o.path} ${w}`;
  if (!st.cache.has(id)) {
    if (st.cache.size > 200) st.cache.clear();
    st.cache.set(id, endpointLines(operationDetail(st.spec, o), w));
  }
  return st.cache.get(id);
}

// left-aligned segments, right-aligned segments, exact width
function row(left, right, w) {
  const rw = Math.min(width(right), w);
  return [...fit(left, w - rw), ...fit(right, rw)];
}

const hint = (pairs) => pairs.flatMap(([k, label]) => [[k, "key"], [` ${label}   `, "dim"]]);

/** draw the whole screen. returns `rows` lines, each { segs, selected } and exactly `cols` wide. */
export function render(st, cols, rows) {
  if (cols < 44 || rows < 9) {
    const out = Array.from({ length: rows }, () => ({ segs: fit([], cols) }));
    out[0] = { segs: fit([[" make the terminal a bit bigger", "dim"]], cols) };
    return out;
  }

  const h = rows - 4; // body height
  st.page = Math.max(h - 1, 1);
  const out = [];
  const push = (segs, sel = false) => out.push({ segs: fit(segs, cols), selected: sel });

  // top bar
  push(
    row(
      [[" ◆ ", "brand"], ["swagger-lookup", "bold"], ["   "], [`${st.info.title} ${st.info.version}`.trim(), "dim"]],
      [[`${st.ops.length} endpoints · ${st.tags.length} tags `, "dim"]],
      cols
    )
  );

  if (st.mode === "detail") {
    const o = selected(st);
    const lines = detailLines(st, o, cols - 6);
    st.scroll = clamp(st.scroll, 0, Math.max(lines.length - h, 0));
    push(row([["  ‹ ", "accent"], ["results", "dim"]], [[`${st.sel + 1} of ${st.results.length} `, "dim"]], cols));
    push([["─".repeat(cols), "faint"]]);
    for (let i = 0; i < h; i++) push([["   "], ...(lines[st.scroll + i] || [])]);
    const more = lines.length > h ? `${st.scroll + 1}-${Math.min(st.scroll + h, lines.length)} of ${lines.length} lines ` : "";
    push(row([[" "], ...hint([["↑↓", "scroll"], ["n p", "next / prev"], ["y", "copy"], ["esc", "back"]])], [[st.toast ? `${st.toast} ` : more, st.toast ? "accent" : "dim"]], cols));
    return out;
  }

  if (st.mode === "tags") {
    const list = visibleTags(st);
    st.tagSel = clamp(st.tagSel, 0, list.length - 1);
    push(row([["  tag › ", "accent"], [st.tagQuery], [" ", "cursor"], ...(st.tagQuery ? [] : [[" type to filter tags", "faint"]])], [[`${list.length - 1} tags `, "dim"]], cols));
    push([["─".repeat(cols), "faint"]]);
    const top = clamp(st.tagSel - Math.floor(h / 2), 0, Math.max(list.length - h, 0));
    for (let i = 0; i < h; i++) {
      const t = list[top + i];
      if (!t) push([]);
      else push(row([["   "], [t.name ?? "all endpoints", t.name ? null : "accent"]], [[`${t.count} `, "dim"]], Math.min(cols, 60)), top + i === st.tagSel);
    }
    push([[" "], ...hint([["↑↓", "move"], ["enter", "pick"], ["esc", "cancel"]])]);
    return out;
  }

  // list mode: search line
  push(
    row(
      [
        ["  › ", "accent"],
        [st.query],
        [" ", "cursor"],
        ...(st.query ? [] : [[" type to search endpoints", "faint"]]),
        ...(st.tag ? [["  "], [` ${st.tag} `, "chip"]] : []),
      ],
      [[`${st.results.length} of ${st.ops.length} `, "dim"]],
      cols
    )
  );

  const wide = cols >= 100;
  const lw = wide ? clamp(Math.floor(cols * 0.42), 40, 64) : cols;
  const rw = cols - lw - 1;
  push(wide ? [["─".repeat(lw), "faint"], ["┬", "faint"], ["─".repeat(rw), "faint"]] : [["─".repeat(cols), "faint"]]);

  if (st.sel < st.top) st.top = st.sel;
  if (st.sel >= st.top + h) st.top = st.sel - h + 1;
  st.top = clamp(st.top, 0, Math.max(st.results.length - h, 0));

  const cur = selected(st);
  const preview = wide && cur ? detailLines(st, cur, rw - 4) : [];

  for (let i = 0; i < h; i++) {
    const o = st.results[st.top + i];
    const isSel = !!o && st.top + i === st.sel;
    let left;
    if (o) {
      left = row(
        [[" "], [o.method.padEnd(7), methodStyle(o.method)], [o.path, o.deprecated ? "faint" : isSel ? "bold" : null]],
        !wide && o.responseSchema ? [[`  → ${o.responseSchema} `, "dim"]] : [],
        lw
      );
    } else if (i === 1 && !st.results.length) {
      left = fit([["   nothing matches. try fewer words, or esc to clear.", "dim"]], lw);
    } else left = fit([], lw);

    if (!wide) {
      push(left, isSel);
      continue;
    }
    let right = preview[i] || [];
    if (i === h - 1 && preview.length > h) right = [["enter to read the rest", "faint"]];
    // paint the two halves separately so the highlight stops at the divider
    out.push({ parts: [{ segs: left, selected: isSel }, { segs: [["│", "faint"], ["  "], ...fit(right, rw - 2)] }] });
  }

  push(
    row(
      [[" "], ...hint([["↑↓", "move"], ["enter", "open"], ["ctrl+t", "tags"], ["ctrl+y", "copy"], ["ctrl+r", "reload"], ["esc", st.query || st.tag ? "clear" : "quit"]])],
      [[st.toast ? `${st.toast} ` : "", "accent"]],
      cols
    )
  );
  return out;
}

export const paintLine = (line, opts = {}) =>
  line.parts ? line.parts.map((p) => paint(p.segs, { ...opts, selected: p.selected })).join("") : paint(line.segs, { ...opts, selected: line.selected });

// ---------- keys ----------

const CSI = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", "1~": "home", "4~": "end", "5~": "pageup", "6~": "pagedown", "7~": "home", "8~": "end" };

/** raw stdin chunk -> list of keys: { n: "up" } for named keys, { c: "a" } for typed characters */
export function parseKeys(chunk) {
  const keys = [];
  let i = 0;
  while (i < chunk.length) {
    const rest = chunk.slice(i);
    const esc = rest.match(/^\x1b(?:\[|O)([0-9;]*[A-Za-z~])/);
    if (esc) {
      const name = CSI[esc[1]] || CSI[esc[1].slice(-1)];
      if (name) keys.push({ n: name });
      i += esc[0].length;
      continue;
    }
    const ch = String.fromCodePoint(rest.codePointAt(0));
    i += ch.length;
    const code = ch.codePointAt(0);
    if (ch === "\x1b") keys.push({ n: "escape" });
    else if (ch === "\r" || ch === "\n") keys.push({ n: "enter" });
    else if (ch === "\x7f" || ch === "\b") keys.push({ n: "backspace" });
    else if (ch === "\t") keys.push({ n: "tab" });
    else if (code < 32) keys.push({ n: `ctrl+${String.fromCharCode(code + 96)}` });
    else keys.push({ c: ch });
  }
  return keys;
}

// ---------- run ----------

export function runTui(spec, { reload } = {}) {
  const { stdin, stdout } = process;
  let st = createState(spec);
  let prev = [];

  const draw = () => {
    const cols = stdout.columns || 80;
    const rows = stdout.rows || 24;
    const frame = render(st, cols, rows).map((l) => paintLine(l));
    let buf = "";
    for (let i = 0; i < frame.length; i++) {
      if (frame[i] !== prev[i]) buf += `\x1b[${i + 1};1H${frame[i]}\x1b[K`;
    }
    if (prev.length > frame.length) buf += `\x1b[${frame.length + 1};1H\x1b[J`;
    prev = frame;
    if (buf) stdout.write(buf);
  };

  return new Promise((done) => {
    const stop = () => {
      stdout.write("\x1b[?25h\x1b[?1049l");
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      stdout.off("resize", onResize);
      process.off("exit", restore);
      done();
    };
    const restore = () => stdout.write("\x1b[?25h\x1b[?1049l");
    const onResize = () => ((prev = []), draw());

    const onData = async (chunk) => {
      for (const key of parseKeys(chunk)) {
        const effect = update(st, key);
        if (effect === "quit") return stop();
        if (effect === "copy") {
          const o = selected(st);
          const text = `${o.method} ${o.path}`;
          // osc 52: asks the terminal to put text on the clipboard. no dependency, works over ssh
          stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
          st.toast = `copied ${text}`;
        }
        if (effect === "reload" && reload) {
          st.toast = "reloading…";
          draw();
          try {
            const keep = { query: st.query, tag: st.tag };
            st = Object.assign(createState(await reload()), keep);
            if (!st.tags.some((t) => t.name === st.tag)) st.tag = null;
            update(st, { n: "noop" });
            st.results = st.query || st.tag ? searchOperations(st.ops, st.query, { tag: st.tag, limit: Infinity }) : st.ops;
            st.toast = `reloaded, ${st.ops.length} endpoints`;
          } catch (err) {
            st.toast = `reload failed: ${err.message}`;
          }
        }
      }
      draw();
    };

    stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
    stdout.on("resize", onResize);
    process.on("exit", restore);
    draw();
  });
}
