import { test } from "node:test";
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
import { loadSpec, listOperations, operationDetail, searchOperations, oneLine, resolve, schemaDefs, apiInfo } from "../src/spec.js";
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
  assert.match(tiny["x-note"], /look them up by name/);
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
  assert.deepEqual((await fs.readdir(path.join(out, "schemas"))).sort(), ["Cat.json", "Dog.json", "Paged_Cat.json", "Paged_Cat_2.json"]);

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
