#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { loadSpec, listOperations, operationDetail, schemaDefs, schemaDetail, searchOperations, oneLine, apiInfo, isUrl, stripControl } from "./spec.js";
import { sync } from "./sync.js";
import { audit } from "./audit.js";
import { paint as paintSegs, endpointLines, schemaLines } from "./pretty.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { bold: paint(1), dim: paint(2), red: paint(31), green: paint(32), yellow: paint(33), cyan: paint(36) };

const HELP = `${c.bold("swagger-lookup")} ${c.dim("v" + pkg.version)}
let your coding agent look things up in a swagger / openapi spec instead of asking the backend team.

${c.bold("usage")}
  swagger-lookup <spec>                      open the interactive browser
  swagger-lookup <command> <spec> [options]

  <spec> is a url or a local file, json or yaml, openapi 3.x or swagger 2.0.
  a swagger ui page url works too. the real spec is found automatically.

${c.bold("commands")}
  ${c.cyan("init")}   <spec>                   print the setup for your agent (mcp config + CLAUDE.md snippet)
  ${c.cyan("mcp")}    <spec>                   run as an mcp server over stdio
  ${c.cyan("sync")}   <spec> [--out dir]       write one small file per endpoint (default: .api-docs)
  ${c.cyan("search")} <spec> <words...>        find endpoints
  ${c.cyan("show")}   <spec> <METHOD> <path>   print one endpoint in full
  ${c.cyan("schema")} <spec> <Name>            print one schema
  ${c.cyan("audit")}  <spec>                   report documentation gaps to send to the backend team

${c.bold("options")}
  --out <dir>            sync: output folder
  --force                sync: write into a folder that has other files in it
  --tag <name>           search: only this tag
  --limit <n>            search: max results (default 25)
  --depth <n>            show/schema: levels of nested schemas to inline
  --name <name>          init: mcp server name (default: api)
  --json                 search/audit/show/schema: machine readable output
  -H, --header "K: v"    extra header when fetching the spec (repeatable)
                         or set SWAGGER_LOOKUP_AUTH to an Authorization header value
  -h, --help
  -v, --version

${c.bold("examples")}
  npx ${pkg.name} https://petstore3.swagger.io/api/v3/openapi.json
  npx ${pkg.name} init https://petstore3.swagger.io/api/v3/openapi.json
  npx ${pkg.name} search ./openapi.yaml pet status
  npx ${pkg.name} sync https://petstore3.swagger.io/api/v3/openapi.json --out .api-docs
`;

// spec text in the messages below is untrusted: no control characters reach the terminal
const clean = (s) => stripControl(s ?? "", { keepNewlines: true });

function fail(msg) {
  console.error(`${c.red("error")} ${clean(msg)}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      force: { type: "boolean" },
      tag: { type: "string" },
      limit: { type: "string" },
      depth: { type: "string" },
      name: { type: "string" },
      json: { type: "boolean" },
      header: { type: "string", short: "H", multiple: true },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
} catch (err) {
  fail(`${err.message}\nrun "swagger-lookup --help" to see the options.`);
}

const { values: opt, positionals } = args;
let [cmd, source, ...rest] = positionals;

if (opt.version) {
  console.log(pkg.version);
  process.exit(0);
}
if (opt.help || !cmd) {
  console.log(HELP);
  process.exit(0);
}

const COMMANDS = ["browse", "init", "mcp", "sync", "search", "show", "schema", "audit"];
if (!COMMANDS.includes(cmd)) {
  // "swagger-lookup <spec>" with no command opens the browser
  if (isUrl(cmd) || existsSync(cmd)) [cmd, source, rest] = ["browse", cmd, positionals.slice(1)];
  else fail(`unknown command "${cmd}". commands: ${COMMANDS.join(", ")}`);
}
if (!source) fail(`"${cmd}" needs a spec: a url or a file path.`);

const headers = {};
for (const h of opt.header || []) {
  const i = h.indexOf(":");
  if (i < 1) fail(`bad --header "${h}". use "Name: value".`);
  headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
}
const envAuth = process.env.SWAGGER_LOOKUP_AUTH || process.env.SWAGGER_AUTH;
// header names are case-insensitive: "-H authorization: x" must win too, not get merged with the env value
if (envAuth && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) headers.Authorization = envAuth;

const int = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(`--${name} must be a whole number.`);
  return n;
};

try {
  await run();
} catch (err) {
  fail(err.message);
}

async function run() {
  if (cmd === "mcp") {
    const { startMcp } = await import("./mcp.js");
    return startMcp(source, { headers, version: pkg.version });
  }

  // check before the (possibly slow) fetch, not after
  if (cmd === "browse" && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    fail(`the browser needs an interactive terminal. try: swagger-lookup search ${source} <words>`);
  }

  const stopSpinner = spinner(`loading ${source}`);
  let spec, found;
  try {
    ({ spec, source: found } = await loadSpec(source, { headers }));
  } finally {
    stopSpinner();
  }
  if (found !== source && cmd !== "browse") console.error(c.dim(`found the spec at ${clean(found)}`));

  if (cmd === "browse") {
    const { runTui } = await import("./tui.js");
    return runTui(spec, { reload: async () => (await loadSpec(source, { headers })).spec });
  }

  if (cmd === "sync") {
    const out = opt.out || ".api-docs";
    const r = await sync(spec, out, found, { force: opt.force });
    console.log(`${c.green("✓")} wrote ${c.bold(out + "/")}  ${r.endpoints} endpoints, ${r.tags} tags, ${r.schemas} schemas`);
    console.log(c.dim(`  start at ${out}/INDEX.md. commit the folder to see api changes as git diffs.`));
    return;
  }

  const ops = listOperations(spec);

  if (cmd === "search") {
    const hits = searchOperations(ops, rest.join(" "), { tag: opt.tag, limit: int(opt.limit, "limit") ?? 25 });
    if (opt.json) return console.log(JSON.stringify(hits.map(({ op, ...o }) => o), null, 2));
    if (!hits.length) return console.log(c.yellow("no matches. try fewer words."));
    for (const o of hits) console.log(colorLine(o));
    return;
  }

  if (cmd === "show") {
    let [method, p] = rest;
    if (method && !p && method.startsWith("/")) [method, p] = [null, method]; // "show spec /path"
    if (!p) fail(`usage: swagger-lookup show <spec> <METHOD> <path>`);
    const norm = (s) => s.toLowerCase().replace(/\/+$/, "");
    const same = ops.filter((o) => norm(o.path) === norm(p));
    const hit = method ? same.find((o) => o.method === method.toUpperCase()) : same[0];
    if (!hit) {
      fail(
        same.length
          ? `${p} has no ${method.toUpperCase()}. available: ${same.map((o) => o.method).join(", ")}`
          : `no endpoint ${p}. try: swagger-lookup search ${source} ${p.split("/").filter(Boolean).pop() || "<words>"}`
      );
    }
    const detail = operationDetail(spec, hit, { depth: int(opt.depth, "depth") });
    if (opt.json || !process.stdout.isTTY) return console.log(JSON.stringify(detail, null, 2));
    return printLines(endpointLines(detail, Math.min((process.stdout.columns || 80) - 2, 100)));
  }

  if (cmd === "schema") {
    const name = rest[0];
    if (!name) fail(`usage: swagger-lookup schema <spec> <Name>`);
    const defs = schemaDefs(spec);
    const key = Object.keys(defs).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key) {
      const near = Object.keys(defs).filter((k) => k.toLowerCase().includes(name.toLowerCase())).slice(0, 15);
      fail(`no schema "${name}".` + (near.length ? ` similar: ${near.join(", ")}` : ""));
    }
    const detail = schemaDetail(spec, key, { depth: int(opt.depth, "depth") });
    if (opt.json || !process.stdout.isTTY) return console.log(JSON.stringify(detail, null, 2));
    return printLines(schemaLines(detail));
  }

  if (cmd === "audit") {
    const r = audit(spec);
    if (opt.json) return console.log(JSON.stringify(r, null, 2));
    const info = apiInfo(spec);
    console.log(`${c.bold(clean(info.title))} ${clean(info.version)}  ${c.dim(`${r.endpoints} endpoints`)}\n`);
    const pct = (n) => (r.endpoints ? Math.round((n / r.endpoints) * 100) : 0);
    for (const k of r.checks) {
      const mark = k.count === 0 ? c.green("✓") : pct(k.count) >= 50 ? c.red("✗") : c.yellow("!");
      console.log(`${mark} ${String(k.count).padStart(5)}  ${String(pct(k.count)).padStart(3)}%  ${k.label}`);
      if (k.count && k.count <= 5) for (const e of k.endpoints) console.log(c.dim(`              ${clean(e)}`));
    }
    const worst = r.worstTags.filter((t) => t.issues);
    if (worst.length) {
      console.log(`\n${c.bold("tags with the most gaps")}`);
      for (const t of worst) console.log(`  ${String(t.issues).padStart(5)}  ${clean(t.tag)} ${c.dim(`(${t.endpoints} endpoints)`)}`);
    }
    console.log(c.dim(`\n--json gives the full list of endpoints per check.`));
    return;
  }

  if (cmd === "init") return init(spec, ops);
}

function printLines(lines) {
  console.log("\n" + lines.map((l) => " " + paintSegs(l, { color: useColor })).join("\n") + "\n");
}

// a small "still working" line on stderr, only when a person is watching
function spinner(text) {
  if (!process.stderr.isTTY || cmd === "mcp") return () => {};
  const frames = process.platform === "win32" && !process.env.WT_SESSION ? ["|", "/", "-", "\\"] : ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const tick = () => process.stderr.write(`\r${c.cyan(frames[i++ % frames.length])} ${c.dim(text.slice(0, (process.stderr.columns || 80) - 4))}`);
  tick();
  const timer = setInterval(tick, 80);
  return () => {
    clearInterval(timer);
    process.stderr.write("\r\x1b[K");
  };
}

function colorLine(o) {
  const m = { GET: c.green, POST: c.yellow, PUT: c.cyan, PATCH: c.cyan, DELETE: c.red }[o.method] || c.dim;
  const t = (s) => stripControl(s);
  return (
    `${m(o.method.padEnd(6))} ${c.bold(t(o.path))}` +
    (o.requestSchema ? c.dim(`  body:${t(o.requestSchema)}`) : "") +
    (o.responseSchema ? c.dim(`  -> ${t(o.responseSchema)}`) : "") +
    (o.deprecated ? c.red("  [deprecated]") : "") +
    (o.summary ? c.dim(`  # ${t(o.summary.split("\n")[0]).trim().slice(0, 80)}`) : "")
  );
}

function init(spec, ops) {
  const info = apiInfo(spec);
  const name = (opt.name || "api").replace(/[^a-zA-Z0-9_-]/g, "-");
  // keep what the user typed: a url stays a url, a file becomes an absolute path
  const target = isUrl(source) ? source : path.resolve(source);
  const win = process.platform === "win32";
  const npx = win ? ["cmd", "/c", "npx"] : ["npx"];
  // a private spec needs its headers in the config too. print placeholders, never the real values:
  // this output gets pasted into mcp.json files that end up in git
  const authKey = Object.keys(headers).find((k) => k.toLowerCase() === "authorization");
  const headerArgs = Object.keys(headers)
    .filter((k) => k !== authKey)
    .flatMap((k) => ["-H", `${k}: <value>`]);
  const AUTH_PLACEHOLDER = "<your Authorization header value>";
  const argv = [...npx, "-y", pkg.name, "mcp", target, ...headerArgs];
  const config = {
    mcpServers: {
      [name]: { command: argv[0], args: argv.slice(1), ...(authKey && { env: { SWAGGER_LOOKUP_AUTH: AUTH_PLACEHOLDER } }) },
    },
  };
  // the printed commands get pasted into a shell: quote paths with spaces, urls with & or ?, etc.
  const q = (s) => {
    // backslash is a path separator on windows but an escape character in posix shells
    if ((win ? /^[\w@%+=:,./\\-]+$/ : /^[\w@%+=:,./-]+$/).test(s)) return s;
    return win ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
  };
  const shell = (parts) => parts.map(q).join(" ");

  console.log(`${c.green("✓")} ${c.bold(clean(info.title))} ${clean(info.version)}  ${c.dim(`${ops.length} endpoints, ${clean(info.specVersion)}`)}

${c.bold("1. add the mcp server")}

${c.dim("claude code:")}
  claude mcp add ${name} -s user ${authKey ? shell(["-e", `SWAGGER_LOOKUP_AUTH=${AUTH_PLACEHOLDER}`]) + " " : ""}-- ${shell(argv)}

${c.dim("cursor, vs code, windsurf and others (mcp.json):")}
${JSON.stringify(config, null, 2).replace(/^/gm, "  ")}
${authKey || headerArgs.length ? `\n${c.yellow("!")} replace the ${c.bold("<…>")} placeholders with your real header values. they are not printed on purpose,\n  so a token never ends up in a config file you commit.\n` : ""}
${c.bold("2. tell your agent to use it")} ${c.dim("(CLAUDE.md / AGENTS.md)")}

  ## backend api
  - before asking anything about a backend endpoint, look it up with the ${name} mcp tools:
    api_overview, search_endpoints, get_endpoint, get_schema.
  - if the backend team says they deployed changes, call reload_spec first.
  - only ask the backend team when the spec is missing something, is ambiguous, or looks wrong.
    write the question as: endpoint, what the spec says, what you expected, the question.

${c.bold("no mcp?")} write the spec into your repo instead, any agent can read it:
  npx ${pkg.name} sync ${shell([target, ...headerArgs])} --out .api-docs
`);
}
