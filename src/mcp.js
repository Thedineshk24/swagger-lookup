// mcp server: the agent searches the api without ever loading the whole spec
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadSpec, listOperations, operationDetail, schemaDefs, schemaDetail, searchOperations, oneLine, apiInfo } from "./spec.js";

export async function startMcp(source, { headers, version = "0.0.0" } = {}) {
  let spec, ops, loadedAt, stale;
  const load = async () => {
    const r = await loadSpec(source, { headers, cacheFallback: true });
    spec = r.spec;
    ops = listOperations(spec);
    loadedAt = new Date();
    stale = r.fromCache;
    // stdout belongs to the mcp protocol, so talk on stderr
    if (stale) console.error(`swagger-lookup: could not reach ${source}, using the last cached copy`);
  };
  await load();

  const text = (t) => ({ content: [{ type: "text", text: t }] });
  // every lookup tool only reads the spec already in memory
  const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
  const server = new McpServer({ name: "swagger-lookup", version });

  server.registerTool(
    "api_overview",
    {
      description: "Start here. API title, base url, auth schemes, and every tag (controller) with its endpoint count.",
      annotations: READ_ONLY,
    },
    async () => {
      const info = apiInfo(spec);
      const counts = {};
      for (const o of ops) counts[o.tag] = (counts[o.tag] || 0) + 1;
      return text(
        [
          `${info.title} ${info.version} (${info.specVersion})`,
          info.servers.length ? `base url: ${info.servers.join(", ")}` : null,
          info.auth.length ? `auth: ${info.auth.join("; ")}` : null,
          `${ops.length} endpoints, loaded ${loadedAt.toISOString()}${stale ? " FROM CACHE (spec url unreachable, may be outdated)" : ""}`,
          ``,
          ...Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => `${t} (${n})`),
        ]
          .filter((l) => l !== null)
          .join("\n")
      );
    }
  );

  server.registerTool(
    "search_endpoints",
    {
      description:
        "Find endpoints by words from the path, tag, operationId, summary or schema names. Returns one line per endpoint: METHOD path body:RequestSchema -> ResponseSchema.",
      inputSchema: {
        query: z.string().describe("a few words, e.g. 'article dashboard' or 'POST attendee'"),
        tag: z.string().optional().describe("only search inside this tag"),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ query, tag, limit }) => {
      const hits = searchOperations(ops, query, { tag, limit: limit ?? 25 });
      return text(hits.length ? hits.map(oneLine).join("\n") : "no matches. try fewer words, or api_overview to see the tags.");
    }
  );

  server.registerTool(
    "list_endpoints",
    { description: "List every endpoint in one tag (controller).", inputSchema: { tag: z.string() }, annotations: READ_ONLY },
    async ({ tag }) => {
      const hits = ops.filter((o) => o.tag.toLowerCase() === tag.toLowerCase());
      return text(hits.length ? hits.map(oneLine).join("\n") : `no tag "${tag}". use api_overview to see the tags.`);
    }
  );

  server.registerTool(
    "get_endpoint",
    {
      description: "Full detail for one endpoint: parameters, request body and all responses, with schemas inlined.",
      inputSchema: {
        method: z.string().describe("GET, POST, ..."),
        path: z.string().describe("exact path from search_endpoints, e.g. /api/Article/{id}"),
        depth: z.number().int().min(0).max(6).optional().describe("levels of nested schemas to inline. leave out to get as much as fits"),
      },
      annotations: READ_ONLY,
    },
    async ({ method, path, depth }) => {
      const norm = (p) => p.toLowerCase().replace(/\/+$/, "");
      const o = ops.find((x) => x.method === method.toUpperCase() && norm(x.path) === norm(path));
      if (!o) {
        const other = ops.filter((x) => norm(x.path) === norm(path)).map((x) => x.method);
        return text(
          other.length
            ? `${path} exists but not with ${method.toUpperCase()}. available: ${other.join(", ")}`
            : "not found. use search_endpoints with part of the path."
        );
      }
      return text(JSON.stringify(operationDetail(spec, o, { depth }), null, 2));
    }
  );

  server.registerTool(
    "get_schema",
    {
      description: "Definition of one schema / model by name, e.g. ArticleResponse.",
      inputSchema: { name: z.string(), depth: z.number().int().min(0).max(6).optional() },
      annotations: READ_ONLY,
    },
    async ({ name, depth }) => {
      const defs = schemaDefs(spec);
      const key = Object.keys(defs).find((k) => k.toLowerCase() === name.toLowerCase());
      if (!key) {
        const near = Object.keys(defs).filter((k) => k.toLowerCase().includes(name.toLowerCase())).slice(0, 20);
        return text(`no schema "${name}".` + (near.length ? ` similar: ${near.join(", ")}` : ""));
      }
      return text(JSON.stringify(schemaDetail(spec, key, { depth }), null, 2));
    }
  );

  server.registerTool(
    "reload_spec",
    {
      description: "Fetch the spec again. Use after the backend team deploys changes.",
      // reads the spec url again, but changes nothing anywhere
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        await load();
        return text(`reloaded: ${ops.length} endpoints${stale ? " (from cache, the spec url was unreachable)" : ""}`);
      } catch (err) {
        return text(`reload failed, still using the previous copy: ${err.message}`);
      }
    }
  );

  await server.connect(new StdioServerTransport());
}
