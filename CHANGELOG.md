# Changelog

## 0.2.4

- `get_endpoint` / `get_schema` (and `show`, `sync`) now really stay under the ~40KB budget, even when the bulk is an inline schema rather than a `$ref`. Repeated named schemas are shown once, then as `{"$ref": "Name"}`; deep inline objects that still don’t fit become `{"x-cut": "N fields: …"}`. The `x-note` only appears when something was actually left out, and says what
- A schema that is identical under several media types (`application/json`, `application/xml`, …) is shown once; the others say `{"x-same-as": "application/json"}`
- MCP: JSON results are compact (no indentation), so the same detail costs fewer tokens
- MCP: “not found” results from `get_endpoint`, `get_schema` and `list_endpoints`, and a failed `reload_spec`, are flagged `isError`
- MCP: the server starts even when the spec can’t be loaded. Tools return the load error and try again on the next call, instead of the client only showing the server as failed. Startup no longer waits for the spec

## 0.2.3

- Include `CHANGELOG.md` in the published package
- Republish with a normal `npm publish` so the npmjs.com package page shows the real README instead of the `0.0.0-stage` holding placeholder left by staged publishing

## 0.2.2

Hardening, safer discovery, and examples that actually run.

### Security and robustness

- Strip control characters from spec text before it reaches the terminal or TUI paint path
- Print `init` MCP config with `<…>` placeholders for auth/extra headers — real token values are never echoed
- Quote paths and args in printed shell commands (spaces, backslashes, etc.)
- Treat `-H Authorization` as case-insensitive so it correctly wins over `SWAGGER_LOOKUP_AUTH`
- During Swagger UI discovery, send auth headers only to the docs page’s own origin
- Cap discovery probe timeouts so dead candidate URLs cannot stall for minutes
- Cache under a per-user `0700` temp dir with `0600` files; refuse a cache folder that isn’t ours
- Snapshot the fetched spec before `prepare()` so a cached Swagger 2.0 reload keeps parameter types
- Track `$ref` cycles by full JSON Pointer so `headers/X` and `schemas/X` are not treated as one node
- Sync: never delete someone else’s `INDEX.md` / `endpoints/` / `schemas/` even with `--force`; case-insensitive clash check on macOS/Windows
- Coerce non-string YAML tags / summaries / operationIds to strings so they don’t crash search or rendering
- MCP tools registered with read-only annotations
- Check for an interactive TTY before fetching when opening the terminal browser

### Display

- Terminal width accounts for CJK, emoji, and combining marks (`strWidth` / safer `fit` + `wrap`)
- Clamp TUI scroll when several keys arrive in one stdin chunk

### Discovery and docs

- Discover Petstore-style `swagger-initializer.js` pages (`url: definitionURL` + absolute spec URLs in the same file)
- Prefer same-host candidates; add common paths like `/v2/swagger.json` and `/api/v3/openapi.json`
- Clearer errors when a host does not resolve (e.g. placeholder example domains)
- README, usage guide, and CLI help use live Petstore URLs instead of fake `api.example.com` hosts
- Sync writes `schemas/_INDEX.md` mapping real schema names to slugged filenames

## 0.2.1

- Rewrote the npm package README for install, MCP, CLI, and options
- First staged release under `@dinesh-katariya/swagger-lookup` with the public docs page content

## 0.2.0

- Initial public release: CLI, MCP server, sync, audit, and terminal browser
- OpenAPI 3.0 / 3.1 and Swagger 2.0 support
