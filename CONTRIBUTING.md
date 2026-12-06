# contributing

thanks for looking at this. the useful changes are the ones that make a spec easier for an agent to search, or make a wrong answer harder to give.

## setup

node 18.3 or newer.

```bash
git clone https://github.com/Thedineshk24/swagger-lookup.git
cd swagger-lookup
npm install
npm test
npm run build
```

`npm test` runs vitest over `test/`. `npm run build` runs the tests and a dry-run pack. there is no compile step; the cli is `src/cli.js`. to publish a release: bump the version in `package.json`, commit, then `npm run publish:npm`.

to try it on a fixture:

```bash
node src/cli.js test/fixtures/petstore-full-v3.yaml
node src/cli.js search test/fixtures/petstore-v2.json pet status
node src/cli.js audit test/fixtures/sample-aspnet.json
```

`scripts/preview.mjs` renders real tui frames to html so you can look at the layout without a terminal:

```bash
node scripts/preview.mjs > preview.html
```

## where things live

| path | what it does |
| --- | --- |
| `src/cli.js` | commands, flags, help text |
| `src/spec.js` | load a url or file, find a spec behind a swagger ui page, normalize swagger 2.0 and openapi 3.x, search, and shrink one endpoint |
| `src/mcp.js` | the six mcp tools |
| `src/sync.js` | write `.api-docs` |
| `src/audit.js` | documentation-gap checks |
| `src/pretty.js` | shared line rendering for the cli and the tui |
| `src/tui.js` | the terminal browser. state, update, and render are pure so tests can drive them |
| `test/fixtures/` | real-shaped specs: petstore 2.0 and 3.x, form uploads, openapi 3.1 edges, an asp.net page |
| `test/spec.test.js` | loading, search, sync, audit, cli, mcp |
| `test/tui.test.js` | keys, layout, filtering |

## changing behavior

- add a fixture under `test/fixtures/` when the case is a spec shape, and assert on it from `test/spec.test.js`. the existing fixtures cover swagger 2.0 bodies, form data, `$ref` cycles, external refs, and swagger ui discovery.
- keep agent-facing text small. `operationDetail` and `schemaDetail` already stop inlining once the payload gets large. a change that dumps a whole spec into one tool response is a bug.
- `prepare()` mutates the loaded spec in memory so every later reader sees one shape. do not follow `$ref`s that leave the file.
- sync output must stay stable. no timestamps, no random key order. a second sync of an unchanged spec has to be an empty diff. sync may only delete the names listed in `OWNED` in `src/sync.js`.
- the tui must keep drawing exactly `rows` lines of exactly `cols` columns. `test/tui.test.js` checks that.
- user-facing errors go through `fail()` in the cli, or come back as tool text in mcp. stdout on the mcp server belongs to the protocol. logs go to stderr.

match the code around the change. messages are short and lowercase. comments explain a constraint, not the next line.

## pull requests

1. run `npm test` and make sure it passes.
2. describe the spec shape or the command you changed, and why an agent would notice.
3. leave out `node_modules`, `.api-docs`, `preview.html`, and anything with a token. `.gitignore` already skips those. auth for a private spec belongs in `-H` or `SWAGGER_LOOKUP_AUTH`, never in a committed file.

issues and pull requests: https://github.com/Thedineshk24/swagger-lookup/issues
