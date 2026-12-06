import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadSpec, listOperations, operationDetail, searchOperations, oneLine, resolve, schemaDefs, apiInfo, prepare } from "../src/spec.js";
import { sync } from "../src/sync.js";
import { audit } from "../src/audit.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => path.join(here, "fixtures", f);
const cli = path.join(here, "..", "src", "cli.js");
const run = promisify(execFile);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "swl-test-"));
const load = async (f) => (await loadSpec(fx(f))).spec;
const find = (ops, method, p) => ops.find((o) => o.method === method && o.path === p);

async function serve(routes) {
  const server = http.createServer((req, res) => {
    const r = routes[req.url.split("?")[0]];
    if (!r) return res.writeHead(404).end("nope");
    res.writeHead(200, { "content-type": r.type || "application/json" }).end(typeof r.body === "function" ? r.body(req) : r.body);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => server.close(ok)) };
}

test("openapi 3.0 yaml: petstore", async () => {
  const spec = await load("petstore-full-v3.yaml");
  const ops = listOperations(spec);
  assert.equal(ops.length, 19);
  const add = find(ops, "POST", "/pet");
  assert.equal(add.requestSchema, "Pet");
  assert.equal(add.responseSchema, "Pet");
  assert.equal(find(ops, "GET", "/pet/findByStatus").responseSchema, "Pet[]");
  const d = operationDetail(spec, add);
  assert.equal(d.requestBody.content["application/json"].schema["x-schema"], "Pet");
  assert.equal(d.requestBody.content["application/json"].schema.properties.category["x-schema"], "Category");
});

test("swagger 2.0 json: body parameter becomes requestBody", async () => {
  const spec = await load("petstore-v2.json");
  const ops = listOperations(spec);
  const add = find(ops, "POST", "/pets");
  assert.equal(add.requestSchema, "NewPet");
  assert.equal(add.responseSchema, "Pet");
  assert.equal(find(ops, "GET", "/pets").responseSchema, "Pet[]");
  const d = operationDetail(spec, add);
  assert.ok(d.requestBody.required);
  assert.deepEqual(d.requestBody.content["application/json"].schema.required, ["name"]);
  assert.equal(d.parameters, undefined, "body param must not stay in parameters");
  assert.match(apiInfo(spec).servers[0], /petstore\.swagger\.io\/api$/);
});

test("swagger 2.0: formData, shared params, $ref params and responses", async () => {
  const spec = await load("form-v2.json");
  const o = listOperations(spec)[0];
  assert.equal(o.requestSchema, "multipart");
  assert.equal(o.responseSchema, "File[]");
  assert.deepEqual(o.params.sort(), ["id:path!", "limit:query"]);
  const d = operationDetail(spec, o);
  const body = d.requestBody.content["multipart/form-data"].schema;
  assert.deepEqual(body.properties.file, { type: "string", format: "binary" });
  assert.deepEqual(body.required, ["file"]);
  assert.equal(d.parameters.find((p) => p.name === "limit").schema.maximum, 100);
  assert.equal(d.responses["404"].content["application/json"].schema["x-schema"], "Error");
});

test("openapi 3.1 edge cases", async () => {
  const spec = await load("edge-v31.yaml");
  const ops = listOperations(spec);
  const ab = find(ops, "GET", "/a-b");
  assert.equal(ab.responseSchema, "Cat|Dog");
  assert.deepEqual(ab.params, ["X-Tenant:header!", "page:query!"], "operation param overrides the path-level one");
  assert.equal(find(ops, "GET", "/a_b").responseSchema, "object", "$ref response is followed");
  assert.equal(find(ops, "POST", "/upload").requestSchema, "multipart", "$ref requestBody is followed");
  assert.ok(find(ops, "GET", "/A_B").deprecated);

  // cycles stop, siblings of $ref survive, external refs are marked
  const shared = operationDetail(spec, find(ops, "GET", "/a_b"), { depth: 6 }).responses["200"].content["application/json"].schema;
  assert.equal(shared.properties.pet.description, "sibling kept");
  assert.deepEqual(shared.properties.pet.properties.friend.properties.owner, { $ref: "Cat" });
  const ext = operationDetail(spec, find(ops, "GET", "/A_B")).responses["200"].content["application/json"].schema;
  assert.deepEqual(ext, { $ref: "other-file.yaml#/Thing", external: true });
  assert.deepEqual(resolve(spec, schemaDefs(spec).Cat, 0), { type: "object", properties: { name: { type: ["string", "null"] }, friend: { $ref: "Dog" } } });
});

test("big schemas are cut down to fit, small ones are inlined fully", async () => {
  const spec = await load("petstore-full-v3.yaml");
  const o = find(listOperations(spec), "POST", "/pet");
  assert.equal(operationDetail(spec, o)["x-note"], undefined);
  const tiny = operationDetail(spec, o, { maxBytes: 1500 });
  assert.match(tiny["x-note"], /look(ed)? up by name/);
  assert.ok(JSON.stringify(tiny).length <= 1500, "the note counts toward the budget");
  assert.ok(JSON.stringify(tiny).length < JSON.stringify(operationDetail(spec, o)).length);
  assert.equal(listOperations(await load("petstore-v2.json"))[0].tag, "pets", "untagged specs are grouped by path");
});

test("search: all words win, falls back to some words, tag filter", async () => {
  const ops = listOperations(await load("petstore-full-v3.yaml"));
  assert.equal(searchOperations(ops, "find status")[0].path, "/pet/findByStatus");
  assert.deepEqual(searchOperations(ops, "delete order").map(oneLine)[0].split("  ")[0], "DELETE /store/order/{orderId}");
  assert.ok(searchOperations(ops, "inventory zzzzz").some((o) => o.path === "/store/inventory"));
  assert.equal(searchOperations(ops, "zzzzz").length, 0);
  assert.ok(searchOperations(ops, "", { tag: "USER" }).every((o) => o.tag === "user"));
  assert.equal(searchOperations(ops, "pet", { limit: 2 }).length, 2);
});

test("sync: no filename collisions, safe overwrite, stable output", async () => {
  const dir = await tmp();
  const out = path.join(dir, "docs");
  const spec = await load("edge-v31.yaml");
  const r = await sync(spec, out, "edge");
  assert.deepEqual(r, { endpoints: 4, tags: 3, schemas: 4 });

  const tags = (await fs.readdir(path.join(out, "endpoints"))).sort();
  assert.deepEqual(tags, ["Con_", "con__2", "upload"], "windows reserved names and case clashes are avoided");
  const files = (await fs.readdir(path.join(out, "endpoints", "Con_"))).sort();
  assert.deepEqual(files, ["GET__a_b.json", "GET__a_b_2.json", "_INDEX.md"]);
  assert.deepEqual((await fs.readdir(path.join(out, "schemas"))).sort(), ["Cat.json", "Dog.json", "Paged_Cat.json", "Paged_Cat_2.json", "_INDEX.md"]);
  assert.match(await fs.readFile(path.join(out, "schemas", "_INDEX.md"), "utf8"), /- Paged<Cat>  \[schemas\/Paged_Cat\.json\]/);

  // every file the index points at exists
  const index = await fs.readFile(path.join(out, "endpoints", "Con_", "_INDEX.md"), "utf8");
  for (const m of index.matchAll(/\[(endpoints\/[^\]]+)\]/g)) await fs.access(path.join(out, m[1]));

  // same spec twice gives byte-identical files (clean git diffs)
  const before = await fs.readFile(path.join(out, "INDEX.md"), "utf8");
  await sync(spec, out, "edge");
  assert.equal(await fs.readFile(path.join(out, "INDEX.md"), "utf8"), before);

  // never wipes a folder it didn't create
  const mine = path.join(dir, "mine");
  await fs.mkdir(mine);
  await fs.writeFile(path.join(mine, "keep.txt"), "x");
  await assert.rejects(sync(spec, mine, "edge"), /didn't write/);
  await sync(spec, mine, "edge", { force: true });
  assert.equal(await fs.readFile(path.join(mine, "keep.txt"), "utf8"), "x");

  // --force never deletes a schemas/ (or INDEX.md, endpoints/) that sync didn't write
  const theirs = path.join(dir, "theirs");
  await fs.mkdir(path.join(theirs, "schemas"), { recursive: true });
  await fs.writeFile(path.join(theirs, "schemas", "user.sql"), "x");
  await assert.rejects(sync(spec, theirs, "edge", { force: true }), /has its own schemas/);
  assert.equal(await fs.readFile(path.join(theirs, "schemas", "user.sql"), "utf8"), "x");

  // ... in any letter case: macOS and windows disks treat Schemas/ and schemas/ as one folder
  const cased = path.join(dir, "cased");
  await fs.mkdir(path.join(cased, "Schemas"), { recursive: true });
  await fs.writeFile(path.join(cased, "Schemas", "user.sql"), "x");
  await assert.rejects(sync(spec, cased, "edge", { force: true }), /has its own Schemas/);
  assert.equal(await fs.readFile(path.join(cased, "Schemas", "user.sql"), "utf8"), "x");
  await fs.rm(dir, { recursive: true });
});

test("audit finds the gaps", async () => {
  const r = audit(await load("sample-aspnet.json"));
  const count = (k) => r.checks.find((c) => c.key === k).count;
  assert.equal(count("noSummary"), 3);
  assert.equal(count("noErrors"), 2);
  assert.equal(count("errorSameAsSuccess"), 1);
  assert.equal(audit(await load("petstore-full-v3.yaml")).checks.find((c) => c.key === "noSummary").count, 0);
});

test("url loading: raw spec, yaml, swagger ui discovery, headers", async () => {
  const json = await fs.readFile(fx("sample-aspnet.json"), "utf8");
  const yamlText = await fs.readFile(fx("petstore-v3.yaml"), "utf8");
  let seenAuth;
  const s = await serve({
    "/swagger/v1/swagger.json": { body: (req) => ((seenAuth = req.headers.authorization), json) },
    // asp.net style page: config is escaped json inside a script
    "/swagger/index.html": { type: "text/html", body: `<html><script>var configObject = JSON.parse('{\\"urls\\":[{\\"url\\":\\"v1/swagger.json\\",\\"name\\":\\"v1\\"}]}');</script></html>` },
    // newer swagger ui: config lives in a separate script
    "/docs/": { type: "text/html", body: `<html><script src="./swagger-initializer.js"></script></html>` },
    "/docs/swagger-initializer.js": { type: "text/javascript", body: `window.ui = SwaggerUIBundle({ url: "/spec.yaml", dom_id: "#x" })` },
    "/spec.yaml": { type: "text/yaml", body: yamlText },
    // page with no hints: fall back to well known paths
    "/plain": { type: "text/html", body: "<html>hi</html>" },
    "/empty": { type: "text/html", body: "<html>hi</html>" },
  });
  try {
    const raw = await loadSpec(`${s.url}/swagger/v1/swagger.json`, { headers: { Authorization: "Bearer t" } });
    assert.equal(listOperations(raw.spec).length, 3);
    assert.equal(seenAuth, "Bearer t");

    const ui = await loadSpec(`${s.url}/swagger/index.html`);
    assert.equal(ui.source, `${s.url}/swagger/v1/swagger.json`);

    const init = await loadSpec(`${s.url}/docs/`);
    assert.equal(init.source, `${s.url}/spec.yaml`);
    assert.equal(listOperations(init.spec).length, 4);

    const guessed = await loadSpec(`${s.url}/plain`);
    assert.equal(guessed.source, `${s.url}/swagger/v1/swagger.json`);
  } finally {
    await s.close();
  }

  // petstore-style: url: definitionURL (variable); real links are absolute strings in the same file
  const pet = await serve({
    "/": { type: "text/html", body: `<html><script src="./swagger-initializer.js"></script></html>` },
    "/swagger-initializer.js": {
      type: "text/javascript",
      body: (req) => {
        const origin = `http://${req.headers.host}`;
        return `const defaultDefinitionUrl = "https://other.example/v2/swagger.json";
const ossServices = \`petstore3.example=https://petstore3.example/api/v3/openapi.json,${req.headers.host}=${origin}/v2/swagger.json\`;
window.ui = SwaggerUIBundle({ url: definitionURL, dom_id: "#x" });`;
      },
    },
    "/v2/swagger.json": { body: json },
  });
  try {
    const hit = await loadSpec(`${pet.url}/`);
    assert.equal(hit.source, `${pet.url}/v2/swagger.json`);
    assert.equal(listOperations(hit.spec).length, 3);
  } finally {
    await pet.close();
  }
  const none = await serve({ "/empty": { type: "text/html", body: "<html>hi</html>" } });
  try {
    await assert.rejects(loadSpec(`${none.url}/empty`), /no openapi\/swagger spec found/);
  } finally {
    await none.close();
  }
});

test("offline: falls back to the cached copy only when asked", async () => {
  const json = await fs.readFile(fx("sample-aspnet.json"), "utf8");
  const s = await serve({ "/s.json": { body: json } });
  const url = `${s.url}/s.json`;
  await loadSpec(url);
  await new Promise((ok) => setTimeout(ok, 200)); // cache write is fire-and-forget
  await s.close();
  await assert.rejects(loadSpec(url), /could not load/);
  const r = await loadSpec(url, { cacheFallback: true });
  assert.ok(r.fromCache);
  assert.equal(listOperations(r.spec).length, 3);
});

test("offline: a cached swagger 2.0 spec keeps its parameter types", async () => {
  const s = await serve({ "/v2.json": { body: await fs.readFile(fx("form-v2.json"), "utf8") } });
  const url = `${s.url}/v2.json?t=${Date.now()}`;
  const params = (spec) => operationDetail(spec, listOperations(spec)[0]).parameters;
  const live = params((await loadSpec(url)).spec);
  await new Promise((ok) => setTimeout(ok, 200));
  await s.close();
  const cached = await loadSpec(url, { cacheFallback: true });
  assert.ok(cached.fromCache);
  assert.deepEqual(params(cached.spec), live);
  assert.equal(params(cached.spec).find((p) => p.name === "limit").schema.type, "integer");
});

test("a component and a schema with the same name are not mistaken for a cycle", () => {
  const spec = prepare({
    openapi: "3.0.0",
    paths: {
      "/x": {
        get: {
          responses: {
            200: { description: "ok", headers: { RateLimit: { $ref: "#/components/headers/RateLimit" } } },
          },
        },
      },
    },
    components: {
      headers: { RateLimit: { schema: { $ref: "#/components/schemas/RateLimit" } } },
      schemas: { RateLimit: { type: "object", properties: { remaining: { type: "integer" } } } },
    },
  });
  const d = operationDetail(spec, listOperations(spec)[0], { depth: 3 });
  assert.equal(d.responses["200"].headers.RateLimit.schema.properties.remaining.type, "integer");
});

test("discovery sends auth headers only to the docs page's own origin", async () => {
  const json = await fs.readFile(fx("sample-aspnet.json"), "utf8");
  const seen = { page: [], other: [] };
  const other = await serve({ "/spec.json": { body: (req) => (seen.other.push(req.headers.authorization), json) } });
  const page = await serve({
    "/docs/": { type: "text/html", body: (req) => (seen.page.push(req.headers.authorization), `<script src="./swagger-initializer.js"></script>`) },
    "/docs/swagger-initializer.js": {
      type: "text/javascript",
      body: (req) => (seen.page.push(req.headers.authorization), `SwaggerUIBundle({ url: "${other.url}/spec.json" })`),
    },
  });
  try {
    const hit = await loadSpec(`${page.url}/docs/`, { headers: { Authorization: "Bearer secret" } });
    assert.equal(hit.source, `${other.url}/spec.json`);
    assert.deepEqual(seen.other, [undefined], "the other host never gets the token");
    assert.ok(seen.page.every((a) => a === "Bearer secret"), "the page's own origin still does");
  } finally {
    await page.close();
    await other.close();
  }
});

test("an unresolvable host gets a clear error that doesn't blame the url", async () => {
  await assert.rejects(loadSpec("http://no-such-host.invalid/openapi.json"), /could not resolve the host.*network/);
});

test("non-string tags and summaries from yaml do not crash", () => {
  const spec = prepare({
    openapi: "3.0.0",
    paths: { "/x": { get: { tags: [2024], summary: 42, responses: { 200: { description: "ok" } } } } },
  });
  const [o] = listOperations(spec);
  assert.equal(o.tag, "2024");
  assert.match(oneLine(o), /# 42/);
  assert.equal(searchOperations([o], "", { tag: "2024" }).length, 1);
});

test("bad input gives a clear error", async () => {
  await assert.rejects(loadSpec("nope.json"), /file not found/);
  await assert.rejects(loadSpec(path.join(here, "..", "package.json")), /doesn't look like/);
});

test("cli: help, version, search --json, errors exit 1", async () => {
  assert.match((await run("node", [cli, "--help"])).stdout, /commands/);
  assert.match((await run("node", [cli, "-v"])).stdout, /^\d+\.\d+\.\d+/);
  const hits = JSON.parse((await run("node", [cli, "search", fx("petstore-v2.json"), "pets", "--json"])).stdout);
  assert.equal(hits.length, 4);
  assert.match((await run("node", [cli, "show", fx("petstore-v2.json"), "/pets/{id}"])).stdout, /"path": "\/pets\/\{id\}"/);
  assert.match((await run("node", [cli, "schema", fx("petstore-v2.json"), "pet"])).stdout, /NewPet/);
  assert.match((await run("node", [cli, "init", fx("petstore-v2.json"), "--name", "pets"])).stdout, /claude mcp add pets/);
  await assert.rejects(run("node", [cli, "show", fx("petstore-v2.json"), "PUT", "/pets"]), (e) => e.code === 1 && /available: GET, POST/.test(e.stderr));
  await assert.rejects(run("node", [cli, "nope", "x"]), (e) => e.code === 1);
  await assert.rejects(run("node", [cli, "show", fx("petstore-v2.json"), "/"]), (e) => e.code === 1 && !/undefined/.test(e.stderr));

  // a path with spaces is quoted in the printed shell commands
  const dir = await tmp();
  const spaced = path.join(dir, "my specs", "api.json");
  await fs.mkdir(path.dirname(spaced));
  await fs.copyFile(fx("petstore-v2.json"), spaced);
  const initOut = (await run("node", [cli, "init", spaced])).stdout;
  assert.ok(initOut.includes(`mcp '${spaced}'`) || initOut.includes(`mcp "${spaced}"`), initOut);
  assert.ok(initOut.includes(JSON.stringify(spaced)), "mcp.json keeps the raw path");

  // headers become placeholders in the printed config; the real values are never printed
  const withAuth = (
    await run("node", [cli, "init", fx("petstore-v2.json"), "-H", "X-Key: s3cret"], { env: { ...process.env, SWAGGER_LOOKUP_AUTH: "Bearer t0ken" } })
  ).stdout;
  assert.ok(!/s3cret|t0ken/.test(withAuth), "no secrets in the output");
  assert.match(withAuth, /"X-Key: <value>"/);
  assert.match(withAuth, /"SWAGGER_LOOKUP_AUTH": "<your Authorization header value>"/);
  assert.match(withAuth, /-e 'SWAGGER_LOOKUP_AUTH=<your Authorization header value>'/);

  // a posix path with a backslash is quoted, or the shell would eat the backslash
  if (process.platform !== "win32") {
    const dir2 = await tmp();
    const slashed = path.join(dir2, "a\\b.json");
    await fs.copyFile(fx("petstore-v2.json"), slashed);
    assert.ok((await run("node", [cli, "init", slashed])).stdout.includes(`mcp '${slashed}'`));
    await fs.rm(dir2, { recursive: true });
  }

  // control characters in spec text never reach the terminal
  const dir3 = await tmp();
  const evil = path.join(dir3, "evil.json");
  await fs.writeFile(
    evil,
    JSON.stringify({
      openapi: "3.0.0",
      info: { title: "x\u001b]0;pwned\u0007", version: "1" },
      paths: { "/a": { get: { summary: "hi\u001b]52;c;Zm9v\u0007\r", responses: { 200: { description: "ok" } } } } },
    })
  );
  const searched = (await run("node", [cli, "search", evil, "a"])).stdout;
  assert.match(searched, /# hi\]52;c;Zm9v/);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f]/.test(searched), JSON.stringify(searched));
  assert.ok(!/\u001b/.test((await run("node", [cli, "audit", evil])).stdout));
  await fs.rm(dir3, { recursive: true });
  await fs.rm(dir, { recursive: true });
});

test("mcp server: every tool answers", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [cli, "mcp", fx("sample-aspnet.json")] }));
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;
  try {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["api_overview", "get_endpoint", "get_schema", "list_endpoints", "reload_spec", "search_endpoints"]);
    assert.match(await call("api_overview"), /Article \(2\)/);
    assert.match(await call("search_endpoints", { query: "dashboard" }), /GET \/api\/Article\/dashboard\/overview  -> BooleanResponse/);
    assert.match(await call("list_endpoints", { tag: "attendee" }), /POST \/api\/Attendee\/\{id\}  body:PageRequest  -> AttendeePagedResponse/);
    assert.equal(JSON.parse(await call("get_endpoint", { method: "get", path: "/api/article/{id}/" })).responses["200"].content["application/json"].schema["x-schema"], "ArticleResponse");
    assert.match(await call("get_endpoint", { method: "delete", path: "/api/Article/{id}" }), /available: GET/);
    assert.match(await call("get_schema", { name: "attend" }), /similar: Attendee, AttendeePagedResponse/);
    assert.deepEqual(JSON.parse(await call("get_schema", { name: "article" })).properties.related.items, { $ref: "Article" });
    assert.match(await call("reload_spec"), /reloaded: 3 endpoints/);
  } finally {
    await client.close();
  }
});

// a spec with one endpoint whose body is a big inline schema (no $refs to collapse) and five error
// responses that all inline the same named Error schema
function bigInlineSpec() {
  const obj = (n, depth) =>
    depth === 0
      ? { type: "string", description: "a field with a fairly long description so the schema adds up quickly" }
      : { type: "object", properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`field${i}`, obj(n, depth - 1)])) };
  const error = { $ref: "#/components/schemas/Error" };
  const errorResponse = (d) => ({ description: d, content: { "application/json": { schema: error } } });
  return {
    openapi: "3.0.3",
    info: { title: "big", version: "1" },
    paths: {
      "/things": {
        post: {
          requestBody: { content: { "application/json": { schema: obj(8, 3) } } },
          responses: {
            200: { description: "ok", content: { "application/json": { schema: obj(8, 3) } } },
            ...Object.fromEntries(["400", "401", "403", "404", "422"].map((c) => [c, errorResponse(`error ${c}`)])),
          },
        },
      },
    },
    components: {
      schemas: {
        Error: {
          type: "object",
          properties: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`detail${i}`, { type: "string", description: "explains what went wrong" }])),
        },
      },
    },
  };
}

test("the size budget holds even when the big part is inline, not a $ref", async () => {
  const dir = await tmp();
  const file = path.join(dir, "big.json");
  await fs.writeFile(file, JSON.stringify(bigInlineSpec()));
  const spec = (await loadSpec(file)).spec;
  const o = listOperations(spec)[0];
  const full = operationDetail(spec, o, { depth: 3 });
  assert.ok(JSON.stringify(full).length > 40_000, "fixture must be over the default budget");

  const d = operationDetail(spec, o);
  assert.ok(JSON.stringify(d).length <= 40_000, `got ${JSON.stringify(d).length} chars`);
  assert.match(d["x-note"], /x-cut/);
  assert.match(JSON.stringify(d), /"x-cut":"8 fields: field0, field1/);
  // repeated error schema: shown once, then by name
  assert.equal(d.responses["400"].content["application/json"].schema["x-schema"], "Error");
  assert.deepEqual(d.responses["401"].content["application/json"].schema, { $ref: "Error" });
  assert.match(d["x-note"], /appears more than once/);

  // a tighter budget is still respected
  assert.ok(JSON.stringify(operationDetail(spec, o, { maxBytes: 5_000 })).length <= 5_000);
  // an explicit depth means "show me all of it"
  assert.deepEqual(operationDetail(spec, o, { depth: 3 }), full);
  await fs.rm(dir, { recursive: true });
});

test("a schema repeated under several media types is shown once, json first", async () => {
  const spec = await load("petstore-full-v3.yaml");
  const d = operationDetail(spec, find(listOperations(spec), "GET", "/pet/findByStatus"));
  const content = d.responses["200"].content;
  assert.equal(content["application/json"].schema.items["x-schema"], "Pet");
  assert.deepEqual(content["application/xml"], { "x-same-as": "application/json" });
  assert.equal(d["x-note"], undefined, "merging media types loses nothing, so no note");
});

test("mcp server: failed lookups are errors", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [cli, "mcp", fx("sample-aspnet.json")] }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  try {
    assert.equal((await call("get_endpoint", { method: "GET", path: "/nope" })).isError, true);
    assert.equal((await call("get_endpoint", { method: "DELETE", path: "/api/Article/{id}" })).isError, true);
    assert.equal((await call("get_schema", { name: "Nope" })).isError, true);
    assert.equal((await call("list_endpoints", { tag: "nope" })).isError, true);
    const ok = await call("get_endpoint", { method: "GET", path: "/api/Article/{id}" });
    assert.ok(!ok.isError);
    assert.ok(!ok.content[0].text.includes("\n"), "json for the agent is compact");
    // an empty search is an answer, not an error
    assert.ok(!(await call("search_endpoints", { query: "zzzqqq" })).isError);
  } finally {
    await client.close();
  }
});

test("mcp server: starts when the spec can't load, explains why, and recovers", async () => {
  const json = await fs.readFile(fx("sample-aspnet.json"), "utf8");
  const routes = {};
  const s = await serve(routes);
  const route = `/later-${Date.now()}.json`; // unique, so no cached copy from an earlier run can stand in
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [cli, "mcp", s.url + route], stderr: "ignore" }));
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("api_overview"), "server is up and lists its tools");
    const down = await client.callTool({ name: "api_overview", arguments: {} });
    assert.equal(down.isError, true);
    assert.match(down.content[0].text, /could not load the api spec: .*HTTP 404/);
    assert.equal((await client.callTool({ name: "reload_spec", arguments: {} })).isError, true);

    // the backend comes up: the next call just works
    routes[route] = { body: json };
    const up = await client.callTool({ name: "api_overview", arguments: {} });
    assert.ok(!up.isError);
    assert.match(up.content[0].text, /Article \(2\)/);
  } finally {
    await client.close();
    await s.close();
  }
});
