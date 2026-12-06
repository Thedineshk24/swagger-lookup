# @dinesh-katariya/swagger-lookup

Let your coding agent look things up in a Swagger / OpenAPI spec, instead of asking the backend team.

Most backend answers are already in the spec — but a multi‑megabyte OpenAPI file is too big to dump into an agent. This package makes the spec searchable so the agent loads **one endpoint or schema at a time**.

- **CLI** — search, show, audit, and an interactive terminal browser  
- **MCP server** — six tools for Claude Code, Cursor, VS Code, and other MCP clients  
- **Sync** — write small per-endpoint files into your repo for any agent that can read files  

Supports OpenAPI 3.0 / 3.1 and Swagger 2.0. Pass a raw `.json` / `.yaml` URL, a local file, or a Swagger UI page (ASP.NET, Spring, FastAPI, NestJS, Go, Django, and Petstore-style `swagger-initializer.js` layouts are discovered automatically).

**Needs Node.js 18.3+.** It only reads the spec; it never calls your API.

Repository: [github.com/Thedineshk24/swagger-lookup](https://github.com/Thedineshk24/swagger-lookup) · Full guide: [docs/usage.md](https://github.com/Thedineshk24/swagger-lookup/blob/main/docs/usage.md)

## Install

```bash
npm install -g @dinesh-katariya/swagger-lookup
```

Or run without installing:

```bash
npx @dinesh-katariya/swagger-lookup --help
```

The installed command is `swagger-lookup`.

## Quick start

Try it on the public Petstore (raw spec or the docs page both work):

```bash
npx @dinesh-katariya/swagger-lookup https://petstore3.swagger.io/api/v3/openapi.json
npx @dinesh-katariya/swagger-lookup https://petstore.swagger.io/
```

`init` checks the spec and prints MCP config + an agent instruction snippet:

```bash
npx @dinesh-katariya/swagger-lookup init https://petstore3.swagger.io/api/v3/openapi.json
```

For your own API, pass its Swagger UI page or the raw `.json` / `.yaml` URL the same way.

| Key | Action |
| --- | --- |
| type | filter endpoints |
| `↑` `↓` `pgup` `pgdn` | move |
| `enter` | open the endpoint |
| `ctrl+t` | filter by tag |
| `ctrl+y` | copy `METHOD /path` |
| `ctrl+r` | reload the spec |
| `esc` | clear search, then quit |

## Give it to your agent

### 1. MCP server

```bash
claude mcp add petstore -s user -- npx -y @dinesh-katariya/swagger-lookup mcp https://petstore3.swagger.io/api/v3/openapi.json
```

On Windows use `cmd /c npx` instead of `npx`. For Cursor / VS Code, run `init` and paste the printed `mcp.json` block.

| Tool | Purpose |
| --- | --- |
| `api_overview` | title, base URL, auth, tags with counts |
| `search_endpoints` | find endpoints by words (one line each) |
| `list_endpoints` | every endpoint in one tag |
| `get_endpoint` | params, body, responses (kept under ~40KB) |
| `get_schema` | one model by name |
| `reload_spec` | fetch again after a backend deploy |

Responses stay small: a schema already shown in full comes back as `{"$ref": "Name"}` next time, duplicate media types as `{"x-same-as": "…"}`, and deep inline objects that still don’t fit as `{"x-cut": "N fields: …"}`. JSON from the MCP tools is compact (no indentation). If the spec URL is down at startup, the server still starts and tools explain the error / retry on the next call.

Add this to `CLAUDE.md` / `AGENTS.md` (swap `petstore` for the name you used in `init`):

```md
## backend api
- before asking anything about a backend endpoint, look it up with the petstore mcp tools:
  api_overview, search_endpoints, get_endpoint, get_schema.
- if the backend team says they deployed changes, call reload_spec first.
- only ask the backend team when the spec is missing something, is ambiguous, or looks wrong.
  write the question as: endpoint, what the spec says, what you expected, the question.
```

### 2. Files in your repo

```bash
npx @dinesh-katariya/swagger-lookup sync https://petstore3.swagger.io/api/v3/openapi.json --out .api-docs
```

```text
.api-docs/
  INDEX.md
  endpoints/<tag>/_INDEX.md
  endpoints/<tag>/GET__pets_id.json
  schemas/<Name>.json
```

Commit the folder. Re-sync after deploys — unchanged APIs produce an empty git diff.

## Other commands

```bash
npx @dinesh-katariya/swagger-lookup search https://petstore3.swagger.io/api/v3/openapi.json pet status
npx @dinesh-katariya/swagger-lookup show   https://petstore3.swagger.io/api/v3/openapi.json GET /pet/findByStatus
npx @dinesh-katariya/swagger-lookup schema https://petstore3.swagger.io/api/v3/openapi.json Pet
npx @dinesh-katariya/swagger-lookup audit  https://petstore3.swagger.io/api/v3/openapi.json
```

`audit` reports documentation gaps (no description, missing error responses, auth without 401/403, and similar). Use `--json` for a full list to send to the backend team.

## Auth for private specs

```bash
npx @dinesh-katariya/swagger-lookup init https://your-api.example/openapi.json \
  -H "Authorization: Bearer $TOKEN"
```

Or set `SWAGGER_LOOKUP_AUTH` to the Authorization header value. Prefer env vars over committing tokens into MCP config.

## Options

| Option | |
| --- | --- |
| `--out <dir>` | sync output folder (default `.api-docs`) |
| `--force` | sync into a folder that already has other files |
| `--tag <name>` | search inside one tag |
| `--limit <n>` | max search results (default 25) |
| `--depth <n>` | nested schema inline depth for `show` / `schema` |
| `--name <name>` | MCP server name used by `init` (default `api`) |
| `--json` | machine-readable output |
| `-H, --header "K: v"` | extra header when fetching the spec (repeatable) |

## Limits

- `$ref`s that point to other files or URLs are not followed (marked `external`). Bundle the spec first if you need them.
- One spec per MCP server. For several APIs, add several servers with different names.
- Results are only as good as the spec — run `audit` to see the gaps.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
