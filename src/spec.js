// load an openapi / swagger spec and turn it into small, agent-friendly pieces
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { load as yamlLoad } from "js-yaml";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

export const isUrl = (s) => /^https?:\/\//i.test(s);

/**
 * spec text is untrusted: drop control characters (ESC, CR, tab, C1, ...) before it reaches a terminal,
 * so a spec can't inject escape sequences or garble the screen. `keepNewlines` leaves \n for multi-line text.
 */
export const stripControl = (s, { keepNewlines = false } = {}) =>
  String(s).replace(keepNewlines ? /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, "");

// ---------- loading ----------

function parseText(text) {
  const t = text.replace(/^﻿/, "").trim();
  if (t.startsWith("{")) return JSON.parse(t);
  return yamlLoad(t);
}

const looksLikeSpec = (d) =>
  !!d && typeof d === "object" && (d.openapi || d.swagger) && d.paths && typeof d.paths === "object";

async function fetchText(url, headers, timeout = 30_000) {
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json, application/yaml, text/yaml, */*", ...headers },
      signal: AbortSignal.timeout(timeout),
      redirect: "follow",
    });
  } catch (err) {
    const why = err.cause?.code || err.cause?.message || err.message;
    if (/ENOTFOUND|getaddrinfo|Failed to lookup|Name or service not known/i.test(String(why))) {
      throw new Error(`could not resolve the host (${why}). check the url and your network connection`);
    }
    throw new Error(`network error (${why})`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function tryParseUrl(url, headers, timeout) {
  try {
    return parseText(await fetchText(url, headers, timeout));
  } catch {
    return null;
  }
}

// the places frameworks usually serve the raw spec from
const COMMON_PATHS = [
  "/swagger/v1/swagger.json", // asp.net (swashbuckle)
  "/v3/api-docs", // spring (springdoc)
  "/openapi.json", // fastapi
  "/swagger.json",
  "/v2/swagger.json", // swagger petstore and many hand-rolled uis
  "/v2/api-docs", // spring (springfox)
  "/api/v3/openapi.json", // swagger petstore 3
  "/api-docs",
  "/api-json", // nestjs
  "/swagger/doc.json", // go (swag)
  "/openapi.yaml",
  "/api/openapi.json",
  "/api/schema/", // django (drf-spectacular)
];

const looksLikeSpecUrl = (u) =>
  /\.(json|ya?ml)(\?|$)/i.test(u) || /\/(openapi|swagger|api-docs|api-json)(\/|\?|$)/i.test(u);

const isAssetUrl = (u) => /\.(js|css|png|svg|html?|ico)(\?|$)/i.test(u) || /\/validator(\?|$)/i.test(u);

// given a swagger ui page, find the spec it loads
async function discover(pageUrl, html, headers) {
  const page = new URL(pageUrl);
  // the page may point anywhere: only its own origin gets the user's auth headers
  const headersFor = (u) => {
    try {
      return new URL(u).origin === page.origin ? headers : {};
    } catch {
      return {};
    }
  };
  // a guess that doesn't answer fast is not the spec. keep a page full of dead links from stalling for minutes
  const PROBE_TIMEOUT = 10_000;
  const MAX_OTHER_HOST = 4;
  const found = [];
  const scan = (text) => {
    for (const re of [/["']?(?:url|configUrl)["']?\s*:\s*["']([^"']+)["']/g, /\\"url\\"\s*:\s*\\"([^"\\]+)\\"/g]) {
      for (const m of text.matchAll(re)) found.push(m[1]);
    }
    // petstore and similar: url: definitionURL where the real links are string constants elsewhere
    // stop at , and = so host=url maps in one template string split into separate candidates
    for (const m of text.matchAll(/https?:\/\/[^\s"'`<>\\,=]+/g)) {
      const u = m[0].replace(/[),;]+$/, "");
      if (looksLikeSpecUrl(u) && !isAssetUrl(u)) found.push(u);
    }
  };
  scan(html);
  // newer swagger-ui keeps its config in a separate script
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']*(?:initializer|config)[^"']*)["']/gi)) {
    try {
      const src = new URL(m[1], pageUrl).href;
      scan(await fetchText(src, headersFor(src), PROBE_TIMEOUT));
    } catch {}
  }

  const resolved = found
    .filter((c) => !isAssetUrl(c))
    .map((c) => {
      try {
        return new URL(c, pageUrl).href;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  // prefer a spec on the same host as the docs page (petstore initializer lists many hosts)
  const sameHost = resolved.filter((u) => {
    try {
      return new URL(u).host === page.host;
    } catch {
      return false;
    }
  });
  const otherHost = [...new Set(resolved.filter((u) => !sameHost.includes(u)))].slice(0, MAX_OTHER_HOST);
  // nestjs: /api -> /api-json. only for a real path, or "https://host/" would become "https://host-json"
  const base = page.pathname.replace(/\/(index\.html?)?$/, "");
  const candidates = [
    ...sameHost,
    ...otherHost,
    ...(base ? [page.origin + base + "-json"] : []),
    ...COMMON_PATHS.map((p) => page.origin + p),
  ];

  const tried = new Set();
  for (const url of candidates) {
    if (tried.has(url) || tried.size >= 24) continue;
    tried.add(url);
    let doc = await tryParseUrl(url, headersFor(url), PROBE_TIMEOUT);
    // a swagger-config document that points at the real spec(s)
    if (doc && !looksLikeSpec(doc) && typeof doc === "object") {
      const next = doc.urls?.[0]?.url || doc.url;
      if (typeof next === "string" && next) {
        let nextUrl;
        try {
          nextUrl = new URL(next, url).href;
        } catch {
          continue;
        }
        doc = await tryParseUrl(nextUrl, headersFor(nextUrl), PROBE_TIMEOUT);
        if (looksLikeSpec(doc)) return { doc, url: nextUrl };
      }
      continue;
    }
    if (looksLikeSpec(doc)) return { doc, url };
  }
  return null;
}

// one private folder per user: /tmp is shared on linux, and a cached spec may come from a private, auth-only url.
// if the folder exists but isn't ours (someone created it first), don't read or write it.
async function cacheFile(source, { create = false } = {}) {
  const uid = process.getuid?.();
  const dir = path.join(os.tmpdir(), `swagger-lookup-${uid ?? os.userInfo().username}`);
  if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) throw new Error("cache folder is not ours");
  return path.join(dir, crypto.createHash("sha1").update(source).digest("hex") + ".json");
}

/**
 * load a spec from a url (raw spec or a swagger ui page) or a local json/yaml file.
 * returns { spec, source, fromCache }. `source` is where the spec was really found.
 */
export async function loadSpec(source, { headers = {}, cacheFallback = false } = {}) {
  let doc, resolved = source, fromCache = false;

  if (isUrl(source)) {
    try {
      const text = await fetchText(source, headers);
      try {
        doc = parseText(text);
      } catch {
        doc = null;
      }
      if (!looksLikeSpec(doc)) {
        const hit = await discover(source, text, headers);
        if (!hit) {
          throw new Error(
            `no openapi/swagger spec found at ${source}. pass the raw spec url (ends in .json or .yaml) instead of the docs page.`
          );
        }
        doc = hit.doc;
        resolved = hit.url;
      }
      // remember the last good copy so the mcp server can start offline.
      // serialize now: prepare() below rewrites the doc, and a prepared swagger 2.0 doc can't be prepared twice
      const snapshot = JSON.stringify({ resolved, doc });
      cacheFile(source, { create: true })
        .then((file) => fs.writeFile(file, snapshot, { mode: 0o600 }))
        .catch(() => {});
    } catch (err) {
      if (!cacheFallback) throw new Error(`could not load ${source}: ${err.message}`);
      try {
        const cached = JSON.parse(await fs.readFile(await cacheFile(source), "utf8"));
        if (!looksLikeSpec(cached.doc)) throw new Error("bad cache");
        doc = cached.doc;
        resolved = cached.resolved;
        fromCache = true;
      } catch {
        throw new Error(`could not load ${source}: ${err.message} (and no cached copy)`);
      }
    }
  } else {
    let text;
    try {
      text = await fs.readFile(source, "utf8");
    } catch {
      throw new Error(`file not found: ${source}`);
    }
    try {
      doc = parseText(text);
    } catch (err) {
      throw new Error(`${source} is not valid json or yaml: ${err.message}`);
    }
    if (!looksLikeSpec(doc)) throw new Error(`${source} doesn't look like an openapi/swagger spec (no "paths")`);
  }

  return { spec: prepare(doc), source: resolved, fromCache };
}

// ---------- normalizing ----------

// one json pointer segment: url-decoded (when valid), then ~1 -> / and ~0 -> ~
const unescapeSegment = (k) => {
  let s = k;
  try {
    s = decodeURIComponent(k);
  } catch {}
  return s.replace(/~1/g, "/").replace(/~0/g, "~");
};

const refName = (ref) => unescapeSegment(ref.split("/").pop());

// identity of a local $ref for cycle tracking: the whole decoded pointer, not just the last name,
// so components/responses/Pet and components/schemas/Pet are not mistaken for each other
const refKey = (ref) => ref.slice(2).split("/").map(unescapeSegment).join("\0");
const schemaRefKey = (spec, name) => (spec.components?.schemas ? ["components", "schemas", name] : ["definitions", name]).join("\0");

function lookupRef(spec, ref) {
  if (!ref.startsWith("#/")) return undefined; // external file/url refs are not followed
  return ref
    .slice(2)
    .split("/")
    .reduce((o, k) => (o && typeof o === "object" ? o[unescapeSegment(k)] : undefined), spec);
}

// follow a top-level $ref one step (parameters, responses, request bodies)
const deref = (spec, node) => (node && node.$ref ? lookupRef(spec, node.$ref) || node : node);

const V2_SCHEMA_KEYS = ["type", "format", "items", "enum", "default", "minimum", "maximum", "minLength", "maxLength", "pattern", "collectionFormat"];

/**
 * make every operation look the same no matter the spec version:
 * - path-level + operation-level parameters merged and de-referenced
 * - swagger 2.0 body / formData parameters turned into requestBody
 * - swagger 2.0 response schemas turned into content
 */
export function prepare(spec) {
  if (spec["x-swagger-lookup-prepared"]) return spec;
  const v2 = !!spec.swagger;

  for (const item of Object.values(spec.paths || {})) {
    if (!item || typeof item !== "object") continue;
    const shared = (item.parameters || []).map((p) => deref(spec, p));

    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== "object") continue;

      const own = (op.parameters || []).map((p) => deref(spec, p));
      const key = (p) => `${p.in}:${p.name}`;
      const ownKeys = new Set(own.map(key));
      let params = [...shared.filter((p) => !ownKeys.has(key(p))), ...own];

      if (v2) {
        const consumes = op.consumes || spec.consumes || ["application/json"];
        const produces = op.produces || spec.produces || ["application/json"];
        const body = params.find((p) => p.in === "body");
        const form = params.filter((p) => p.in === "formData");

        if (body) {
          op.requestBody = {
            ...(body.description && { description: body.description }),
            required: !!body.required,
            content: { [consumes[0]]: { schema: body.schema || {} } },
          };
        } else if (form.length) {
          const properties = {};
          for (const p of form) {
            const s = {};
            for (const k of V2_SCHEMA_KEYS) if (p[k] !== undefined) s[k] = p[k];
            if (s.type === "file") Object.assign(s, { type: "string", format: "binary" });
            if (p.description) s.description = p.description;
            properties[p.name] = s;
          }
          const required = form.filter((p) => p.required).map((p) => p.name);
          const type =
            consumes.find((c) => /multipart|urlencoded/.test(c)) ||
            (form.some((p) => p.type === "file") ? "multipart/form-data" : "application/x-www-form-urlencoded");
          op.requestBody = {
            content: { [type]: { schema: { type: "object", properties, ...(required.length && { required }) } } },
          };
        }

        params = params
          .filter((p) => p.in !== "body" && p.in !== "formData")
          .map((p) => {
            const out = { name: p.name, in: p.in };
            if (p.required) out.required = true;
            if (p.description) out.description = p.description;
            const s = {};
            for (const k of V2_SCHEMA_KEYS) if (p[k] !== undefined) s[k] = p[k];
            out.schema = s;
            return out;
          });

        for (const [code, raw] of Object.entries(op.responses || {})) {
          const r = { ...deref(spec, raw) };
          if (r.schema) {
            r.content = { [produces[0]]: { schema: r.schema } };
            delete r.schema;
          }
          delete r.examples;
          op.responses[code] = r;
        }
      } else {
        if (op.requestBody) op.requestBody = deref(spec, op.requestBody);
        for (const [code, raw] of Object.entries(op.responses || {})) op.responses[code] = deref(spec, raw);
      }

      op.parameters = params;
    }
  }

  Object.defineProperty(spec, "x-swagger-lookup-prepared", { value: true, enumerable: false });
  return spec;
}

// ---------- reading ----------

/** inline $refs up to `depth` levels. stops on cycles. deeper refs stay as {"$ref": "Name"} */
export function resolve(spec, node, depth = 3, seen = new Set()) {
  if (Array.isArray(node)) return node.map((n) => resolve(spec, n, depth, seen));
  if (!node || typeof node !== "object") return node;
  if (typeof node.$ref === "string") {
    const { $ref, ...siblings } = node;
    if (!$ref.startsWith("#/")) return { $ref, external: true, ...siblings };
    const name = refName($ref);
    const key = refKey($ref);
    if (depth <= 0 || seen.has(key)) return { $ref: name, ...siblings };
    const target = lookupRef(spec, $ref);
    if (!target) return { $ref: name, unresolved: true, ...siblings };
    const next = new Set(seen).add(key);
    return { "x-schema": name, ...resolve(spec, target, depth - 1, next), ...resolve(spec, siblings, depth, seen) };
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = resolve(spec, v, depth, seen);
  return out;
}

function schemaLabel(node) {
  if (!node || typeof node !== "object") return null;
  if (node.$ref) return refName(node.$ref);
  if (node.type === "array" || node.items) {
    const n = schemaLabel(node.items);
    return n ? `${n}[]` : "array";
  }
  for (const k of ["allOf", "oneOf", "anyOf"]) {
    if (Array.isArray(node[k]) && node[k].length) {
      const names = [...new Set(node[k].map(schemaLabel).filter((n) => n && n !== "object" && n !== "null"))];
      if (names.length) return names.slice(0, 3).join(k === "allOf" ? "&" : "|") + (names.length > 3 ? "|…" : "");
    }
  }
  if (Array.isArray(node.type)) return node.type.filter((t) => t !== "null").join("|") || null;
  if (node.format === "binary") return "binary";
  return node.type || null;
}

function contentLabel(content) {
  if (!content || typeof content !== "object") return null;
  const types = Object.keys(content);
  if (!types.length) return null;
  const type = types.find((t) => t.includes("json")) || types[0];
  const label = schemaLabel(content[type]?.schema);
  if (label && label !== "object") return label;
  if (type.includes("multipart")) return "multipart";
  if (type.includes("urlencoded")) return "form";
  if (type.includes("octet-stream")) return "binary";
  return label || type;
}

// specs with no tags (stripe, many hand-written ones) get grouped by their first real path segment
function groupFromPath(p) {
  const seg = p.split("/").find((x) => x && !x.startsWith("{") && !/^(api|rest|v\d+(\.\d+)?)$/i.test(x));
  return seg || "root";
}

/** one light entry per operation. full detail comes from operationDetail() */
export function listOperations(spec) {
  const ops = [];
  for (const [p, item] of Object.entries(spec.paths || {})) {
    if (!item || typeof item !== "object") continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== "object") continue;
      const codes = Object.keys(op.responses || {});
      const ok = codes.find((c) => /^2/.test(c)) || codes.find((c) => c === "default");
      // yaml turns tags like 2024 or yes into numbers / booleans; everything downstream expects strings
      const tag = op.tags?.[0];
      const summary = op.summary || op.description;
      ops.push({
        method: method.toUpperCase(),
        path: p,
        tag: tag !== undefined && tag !== null && tag !== "" ? String(tag) : groupFromPath(p),
        operationId: op.operationId != null ? String(op.operationId) : null,
        summary: summary ? String(summary) : null,
        deprecated: !!op.deprecated,
        requestSchema: contentLabel(op.requestBody?.content),
        responseSchema: ok ? contentLabel(op.responses[ok]?.content) : null,
        params: (op.parameters || []).map((x) => (x.name ? `${x.name}:${x.in}${x.required ? "!" : ""}` : "?")),
        op,
      });
    }
  }
  return ops;
}

function compact(node) {
  if (Array.isArray(node)) return node.map(compact);
  if (!node || typeof node !== "object") return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (v === undefined || v === null) continue;
    if (k === "additionalProperties" && v === false) continue;
    out[k] = compact(v);
  }
  return out;
}

const NOTE_SEEN = 'a schema that appears more than once is shown once, later as {"$ref": "Name"}.';
const NOTE_REFS = 'some schemas are shown as {"$ref": "Name"} to keep this small. look them up by name.';
const NOTE_CUT = 'objects with "x-cut" were shortened to fit. named ones (x-schema) can be looked up by name.';

const isObj = (n) => !!n && typeof n === "object" && !Array.isArray(n);
const size = (o) => JSON.stringify(o).length;

// the same schema under application/json, application/xml, ... is shown once. json keeps the full copy,
// because that's the one people (and pretty.js) read first
function mergeMediaTypes(content) {
  if (!isObj(content)) return content;
  const types = Object.keys(content);
  if (types.length < 2) return content;
  const json = (t) => /json/i.test(t);
  const firstOf = new Map();
  for (const t of [...types.filter(json), ...types.filter((t) => !json(t))]) {
    if (!isObj(content[t]) || content[t].schema === undefined) continue;
    const k = JSON.stringify(content[t]);
    if (!firstOf.has(k)) firstOf.set(k, t);
  }
  const out = {};
  for (const t of types) {
    const first = isObj(content[t]) && content[t].schema !== undefined ? firstOf.get(JSON.stringify(content[t])) : t;
    out[t] = first === t ? content[t] : { "x-same-as": first };
  }
  return out;
}

function mergeAllMediaTypes(d) {
  if (isObj(d.requestBody?.content)) d.requestBody = { ...d.requestBody, content: mergeMediaTypes(d.requestBody.content) };
  if (isObj(d.responses)) {
    for (const [code, r] of Object.entries(d.responses)) {
      if (isObj(r?.content)) d.responses[code] = { ...r, content: mergeMediaTypes(r.content) };
    }
  }
  return d;
}

// a named schema inlined again with the exact same content becomes {"$ref": "Name"} after the first time.
// small ones stay inline: replacing them saves little and reads worse
function dedupeNamed(node, seen, hit) {
  if (Array.isArray(node)) return node.map((n) => dedupeNamed(n, seen, hit));
  if (!isObj(node)) return node;
  if (typeof node["x-schema"] === "string") {
    const k = JSON.stringify(node);
    if (k.length > 200) {
      if (seen.has(k)) {
        hit.n++;
        return { $ref: node["x-schema"] };
      }
      seen.add(k);
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = dedupeNamed(v, seen, hit);
  return out;
}

const KID_KEYS = ["items", "additionalProperties", "not", "contains"];
const LIST_KEYS = ["allOf", "oneOf", "anyOf", "prefixItems"];
const hasNested = (s) =>
  isObj(s.properties) || isObj(s.items) || isObj(s.additionalProperties) || LIST_KEYS.some((k) => Array.isArray(s[k]));

// a deep inline schema reduced to its name, type and field names
function shorten(s) {
  const names = isObj(s.properties) ? Object.keys(s.properties) : [];
  if (!names.length && isObj(s.items)) return compact({ "x-schema": s["x-schema"], type: "array", items: shorten(s.items) });
  const list = LIST_KEYS.find((k) => Array.isArray(s[k]));
  const what = names.length
    ? `${names.length} fields: ${names.slice(0, 40).join(", ")}${names.length > 40 ? ", …" : ""}`
    : list
      ? `${list} ${s[list].length} schemas`
      : "nested schema";
  return compact({ "x-schema": s["x-schema"], type: s.type ?? (names.length ? "object" : undefined), "x-cut": what });
}

// shorten every nested schema deeper than maxLevel. -1 shortens the top-level schemas too
function pruneSchema(s, maxLevel, level, hit) {
  if (!isObj(s) || s["x-cut"]) return s;
  if (level > maxLevel && hasNested(s)) {
    hit.n++;
    return shorten(s);
  }
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "properties" && isObj(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([p, ps]) => [p, pruneSchema(ps, maxLevel, level + 1, hit)]));
    } else if (KID_KEYS.includes(k) && isObj(v)) out[k] = pruneSchema(v, maxLevel, level + 1, hit);
    else if (LIST_KEYS.includes(k) && Array.isArray(v)) out[k] = v.map((x) => pruneSchema(x, maxLevel, level + 1, hit));
    else out[k] = v;
  }
  return out;
}

// walk an endpoint detail and prune every schema in it (parameters, bodies, responses, headers)
function pruneDetail(node, maxLevel, hit, key) {
  if (key === "schema" && isObj(node)) return pruneSchema(node, maxLevel, 0, hit);
  if (Array.isArray(node)) return node.map((n) => pruneDetail(n, maxLevel, hit));
  if (!isObj(node)) return node;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, pruneDetail(v, maxLevel, hit, k)]));
}

/**
 * keep one endpoint or schema under maxBytes of compact json, so it never floods the agent's context.
 * repeated schemas are dropped first (nothing is lost). then two ways to cut: inline fewer $refs, and
 * shorten deep inline objects. which one helps depends on the spec, so try the combinations and keep
 * the biggest result that fits: that's the one that kept the most.
 */
function fit(build, maxDepth, maxBytes, prune) {
  const full = build(maxDepth);
  const fullSize = size(full);
  if (fullSize <= maxBytes) return full;

  const room = maxBytes - 300; // the x-note counts too
  let best = null;
  for (let d = maxDepth; d >= 0; d--) {
    const raw = d === maxDepth ? full : build(d);
    const refsCut = d < maxDepth && size(raw) !== fullSize;
    const seen = { n: 0 };
    let out = dedupeNamed(raw, new Set(), seen);
    let cut = false;
    for (let level = 6; level >= -1 && size(out) > room; level--) {
      const hit = { n: 0 };
      const next = prune(out, level, hit);
      if (hit.n) [out, cut] = [next, true];
    }
    const n = size(out);
    // past the budget, the smallest wins; within it, the biggest
    const better = !best || (n <= room ? best.n > room || n > best.n : best.n > room && n < best.n);
    if (better) best = { out, n, deduped: seen.n > 0, refsCut, cut };
    if (n <= room && !cut) break; // fewer $refs inlined from here on: only less detail
  }

  const note = [best.deduped && NOTE_SEEN, best.refsCut && NOTE_REFS, best.cut && NOTE_CUT].filter(Boolean).join(" ");
  return note ? { ...best.out, "x-note": note } : best.out;
}

/** full detail for one operation. pass `depth` to force how deep schemas are inlined. */
export function operationDetail(spec, entry, { depth, maxBytes = 40_000 } = {}) {
  const { op } = entry;
  const security = op.security ?? spec.security;
  const build = (d) =>
    mergeAllMediaTypes(compact({
      method: entry.method,
      path: entry.path,
      tag: entry.tag,
      operationId: entry.operationId,
      summary: op.summary,
      description: op.description,
      deprecated: op.deprecated || undefined,
      security: security?.length ? security : undefined,
      parameters: op.parameters?.length ? resolve(spec, op.parameters, d) : undefined,
      requestBody: resolve(spec, op.requestBody, d),
      responses: resolve(spec, op.responses, d),
    }));
  return depth === undefined ? fit(build, 3, maxBytes, pruneDetail) : build(depth);
}

/** one schema by exact name, with nested schemas inlined */
export function schemaDetail(spec, name, { depth, maxBytes = 40_000 } = {}) {
  const def = schemaDefs(spec)[name];
  const build = (d) => ({ "x-schema": name, ...compact(resolve(spec, def, d, new Set([schemaRefKey(spec, name)]))) });
  // the top-level schema itself is the thing asked for, so it is never shortened away
  const prune = (s, level, hit) => pruneSchema(s, Math.max(level, 0), 0, hit);
  return depth === undefined ? fit(build, 2, maxBytes, prune) : build(depth);
}

export const schemaDefs = (spec) => spec.components?.schemas || spec.definitions || {};

export function apiInfo(spec) {
  let servers = (spec.servers || []).map((s) => s.url).filter(Boolean);
  if (!servers.length && spec.host) {
    servers = [`${spec.schemes?.[0] || "https"}://${spec.host}${spec.basePath || ""}`];
  }
  const schemes = spec.components?.securitySchemes || spec.securityDefinitions || {};
  return {
    title: spec.info?.title || "api",
    version: spec.info?.version || "",
    specVersion: spec.openapi ? `openapi ${spec.openapi}` : `swagger ${spec.swagger}`,
    servers,
    auth: Object.entries(schemes).map(([name, s]) =>
      [name, s.type, s.scheme, s.in && s.name ? `${s.name} in ${s.in}` : null].filter(Boolean).join(" ")
    ),
  };
}

export function searchOperations(ops, query, { tag, limit = 25 } = {}) {
  const terms = (query || "").toLowerCase().split(/\s+/).filter(Boolean);
  const pool = tag ? ops.filter((o) => o.tag.toLowerCase() === tag.toLowerCase()) : ops;
  if (!terms.length) return pool.slice(0, limit);

  const scored = pool.map((o) => {
    const p = o.path.toLowerCase();
    const hay = [o.method, p, o.tag, o.operationId, o.summary, o.requestSchema, o.responseSchema]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    let hits = 0, score = 0;
    for (const t of terms) {
      if (!hay.includes(t)) continue;
      hits++;
      score += p.includes(t) ? 3 : 1;
      if (o.method.toLowerCase() === t) score += 1;
    }
    return { o, hits, score: score - p.length / 1000 };
  });

  // every word matching beats some words matching
  const all = scored.filter((s) => s.hits === terms.length);
  const pick = all.length ? all : scored.filter((s) => s.hits > 0);
  return pick.sort((a, b) => b.hits - a.hits || b.score - a.score).slice(0, limit).map((s) => s.o);
}

export const oneLine = (o) =>
  stripControl(`${o.method} ${o.path}`) +
  (o.requestSchema ? `  body:${o.requestSchema}` : "") +
  (o.responseSchema ? `  -> ${o.responseSchema}` : "") +
  (o.deprecated ? "  [deprecated]" : "") +
  (o.summary ? `  # ${stripControl(o.summary.split("\n")[0]).trim().slice(0, 100)}` : "");
