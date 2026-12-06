# how to use swagger-lookup

swagger-lookup reads one openapi or swagger spec and lets you, or a coding agent, look up a single endpoint or schema. it never calls your api.

you need node 18.3 or newer. every example below works with `npx`, so you do not have to install it first. if you want the `swagger-lookup` command on your path:

```bash
npm install -g @dinesh-katariya/swagger-lookup
```

## point it at a spec

`<spec>` in every command is one of these:

| what you have | example |
| --- | --- |
| raw spec url | `https://petstore3.swagger.io/api/v3/openapi.json` |
| local json or yaml file | `./openapi.yaml` |
| swagger ui page | `https://petstore.swagger.io/` |

a docs page is fine. swagger-lookup looks for the spec the page loads, including the usual asp.net, spring, fastapi, nestjs, go, django, and petstore-style `swagger-initializer.js` layouts. if it cannot find one, pass the raw `.json` or `.yaml` url instead.

do not paste a bare url into the shell. always put the command first:

```bash
npx @dinesh-katariya/swagger-lookup https://petstore3.swagger.io/api/v3/openapi.json
```

openapi 3.0, openapi 3.1, and swagger 2.0 all work. swagger 2.0 body and form parameters are turned into a request body so the rest of the tool can treat every spec the same way.

a spec behind auth needs a header. either repeat `-H` or set an environment variable:

```bash
npx @dinesh-katariya/swagger-lookup init https://your-api.example/openapi.json -H "Authorization: Bearer $TOKEN"
```

```bash
export SWAGGER_LOOKUP_AUTH="Bearer $TOKEN"
npx @dinesh-katariya/swagger-lookup search https://your-api.example/openapi.json orders
```

`SWAGGER_AUTH` is accepted as the same value when `SWAGGER_LOOKUP_AUTH` is unset. a header you pass with `-H` wins over the environment variable. put the token in your shell, not in a committed mcp config, if the spec is private.

## check the spec and print agent setup

```bash
npx @dinesh-katariya/swagger-lookup init https://petstore3.swagger.io/api/v3/openapi.json
```

`init` loads the spec, prints how many endpoints it found, and prints two things you can paste:

- the `claude mcp add` command, and the `mcp.json` block for cursor, vs code, and anything else that reads mcp config
- a short `CLAUDE.md` / `AGENTS.md` snippet that tells the agent to look the endpoint up before asking a person

`--name pets` changes the mcp server name. the default name is `api`. characters outside letters, numbers, `_`, and `-` are turned into `-`.

a local file is written into that config as an absolute path. a url is kept as a url.

if you pass `-H` or set `SWAGGER_LOOKUP_AUTH` when you run `init`, the printed config includes those headers with `<…>` placeholders instead of the real values: other headers become `-H "Name: <value>"` arguments, and the auth header becomes a `SWAGGER_LOOKUP_AUTH` env entry. fill them in yourself, so a token never lands in a file you commit.

## browse the spec in the terminal

```bash
npx @dinesh-katariya/swagger-lookup https://petstore3.swagger.io/api/v3/openapi.json
npx @dinesh-katariya/swagger-lookup https://petstore.swagger.io/
```

this needs an interactive terminal. type to filter. a wide terminal shows the endpoint list on the left and a preview on the right. a narrow one shows the list only.

| key | what it does |
| --- | --- |
| type | filter endpoints. backspace deletes a character, `ctrl+w` deletes a word, `ctrl+u` clears the query |
| `↑` `↓` or `ctrl+p` `ctrl+n` | move the selection |
| `pgup` `pgdn` `home` `end` | move by a page, or jump |
| `enter` | open the selected endpoint |
| `ctrl+t` | pick a tag. type to filter tags, `enter` applies it |
| `ctrl+y` | copy `METHOD /path` |
| `ctrl+r` | fetch the spec again |
| `esc` | clear the search and the tag filter. press it again to quit |
| `ctrl+c` | quit |

inside an endpoint:

| key | what it does |
| --- | --- |
| `↑` `↓` or `j` `k` | scroll |
| `pgup` `pgdn` `space` | scroll a page |
| `n` `p` or `→` | next and previous result from the list you opened |
| `y` or `ctrl+y` | copy `METHOD /path` |
| `esc` `q` `backspace` `←` | back to the list |

copy asks the terminal to set the clipboard (OSC 52). windows terminal, iterm2, kitty, and wezterm do this. some terminals ignore it. the copied text is only `METHOD /path`, not the whole endpoint.

if the terminal is too small to draw the screen (under 44 columns or 9 rows), the ui asks you to make it bigger.

## look something up from the shell

these commands print for a person when stdout is a terminal, and json when it is piped or when you pass `--json`.

### search

```bash
npx @dinesh-katariya/swagger-lookup search ./openapi.yaml pet status
npx @dinesh-katariya/swagger-lookup search ./openapi.yaml pet --tag store --limit 10
npx @dinesh-katariya/swagger-lookup search ./openapi.yaml pet status --json
```

each hit is one line:

```text
GET    /pet/findByStatus  -> Pet[]  # finds pets by status
```

search matches the method, path, tag, operation id, summary, and the request and response schema names. if every word matches somewhere, those hits win. otherwise you get endpoints that match some of the words. `--tag` limits the search to one tag (case does not matter). `--limit` defaults to 25.

with no words, `search` prints the first `--limit` endpoints (still narrowed by `--tag` if you passed one). the browser and the mcp `list_endpoints` tool are the way to walk a whole tag.

### show one endpoint

```bash
npx @dinesh-katariya/swagger-lookup show ./openapi.yaml POST /pets
npx @dinesh-katariya/swagger-lookup show ./openapi.yaml /pets/{id}
npx @dinesh-katariya/swagger-lookup show ./openapi.yaml GET /pets/{id} --json
npx @dinesh-katariya/swagger-lookup show ./openapi.yaml GET /pets/{id} --depth 1
```

the method is optional when you pass a path. if several methods share that path, you get the first one and the error text lists the others when the method you asked for does not exist.

the readable view shows the summary, auth, parameters, request body, and each response with its fields. `--depth` sets how many levels of nested schemas are inlined. leave it out and the tool keeps the output under about 40KB: a schema already shown in full comes back as `{"$ref": "Name"}` the next time, deeper `$ref`s stay as `{"$ref": "Name"}`, and deep inline objects that still don’t fit are shortened to `{"x-cut": "N fields: …"}`. an `x-note` says which of these happened. a schema that is identical under several media types is shown once, the others say `{"x-same-as": "application/json"}`.

### show one schema

```bash
npx @dinesh-katariya/swagger-lookup schema ./openapi.yaml Pet
npx @dinesh-katariya/swagger-lookup schema ./openapi.yaml pet --json
```

the name match ignores case. if nothing matches, the error lists similar names. `--depth` works the same way as on `show`.

### audit the spec

```bash
npx @dinesh-katariya/swagger-lookup audit ./openapi.yaml
npx @dinesh-katariya/swagger-lookup audit ./openapi.yaml --json
```

`audit` is the list you hand the backend team. it counts:

| check | meaning |
| --- | --- |
| no summary or description | the endpoint has nothing for an agent to read |
| no error responses | no 4xx, 5xx, or `default` response |
| error uses the success schema | a 4xx or 5xx body is identical to the 2xx body |
| success response has no schema | a 2xx other than 204, on a method that should return a body |
| auth but no 401/403 | the endpoint requires a security scheme and documents neither status |
| parameters with no description | at least one parameter has no description |
| GET with a request body | a GET that declares a body |

the text report shows counts and percents, lists the endpoint when a check hits five or fewer, and prints the ten tags with the most gaps. `--json` includes every endpoint id for every check.

## give it to an agent with mcp

one mcp server reads one spec. add another server, with another name, for a second api.

### claude code

```bash
claude mcp add petstore -s user -- npx -y @dinesh-katariya/swagger-lookup mcp https://petstore3.swagger.io/api/v3/openapi.json
```

on windows the command is `cmd /c npx` instead of `npx`:

```bash
claude mcp add petstore -s user -- cmd /c npx -y @dinesh-katariya/swagger-lookup mcp https://petstore3.swagger.io/api/v3/openapi.json
```

### cursor, vs code, and other mcp clients

`init` prints a block like this. put it in the mcp config your client reads (for cursor, that is `~/.cursor/mcp.json` or `.cursor/mcp.json` in the project):

```json
{
  "mcpServers": {
    "petstore": {
      "command": "npx",
      "args": ["-y", "@dinesh-katariya/swagger-lookup", "mcp", "https://petstore3.swagger.io/api/v3/openapi.json"]
    }
  }
}
```

on windows, `command` is `cmd` and `args` starts with `["/c", "npx", "-y", "@dinesh-katariya/swagger-lookup", "mcp", "<spec>"]`.

to send an auth header from the config, add it after the spec url:

```json
"args": ["-y", "@dinesh-katariya/swagger-lookup", "mcp", "https://your-api.example/openapi.json", "-H", "Authorization: Bearer <token>"]
```

prefer an env var in the client's mcp config over pasting a long-lived token into a file you might commit.

### what the agent can call

| tool | when to use it | arguments |
| --- | --- | --- |
| `api_overview` | first call. title, version, base url, auth, and every tag with a count | none |
| `search_endpoints` | you know a few words from the path, tag, summary, or schema | `query` (required), `tag` (optional), `limit` from 1 to 100 (default 25) |
| `list_endpoints` | you want every endpoint in one tag | `tag` |
| `get_endpoint` | you have the exact method and path from search | `method`, `path`, optional `depth` from 0 to 6 |
| `get_schema` | a response came back with `{"$ref": "Name"}` or you need one model | `name`, optional `depth` from 0 to 6 |
| `reload_spec` | the backend team says they deployed | none |

`get_endpoint` wants the path as search printed it, for example `/api/Article/{id}`. a trailing slash and letter case are ignored. if the path exists with a different method, the tool says which methods exist.

`get_schema` also ignores case and suggests similar names.

if the spec url cannot be fetched when the server starts, it uses the last copy it saved and says the result is from cache. `reload_spec` tries again. a failed reload keeps the copy already in memory. the cache lives in a private per-user folder under the system temp directory and is only used by the mcp server. the cli commands fail instead of serving a stale file.

stdout is the mcp protocol. if you run `swagger-lookup mcp` in a terminal by hand you will not see a prompt. that is expected. the client speaks to it over stdin.

### tell the agent to use the tools

add this to `CLAUDE.md` or `AGENTS.md`. `init` prints the same text with your server name filled in.

```md
## backend api
- before asking anything about a backend endpoint, look it up with the petstore mcp tools:
  api_overview, search_endpoints, get_endpoint, get_schema.
- if the backend team says they deployed changes, call reload_spec first.
- only ask the backend team when the spec is missing something, is ambiguous, or looks wrong.
  write the question as: endpoint, what the spec says, what you expected, the question.
```

a good question to a person then looks like: `POST /orders`, the spec says `201` returns `Order`, the client received `200` with no body, is the status code wrong in the spec?

## give it to an agent as files

use this when the agent cannot run an mcp server, or when you want api changes in git history.

```bash
npx @dinesh-katariya/swagger-lookup sync https://petstore3.swagger.io/api/v3/openapi.json --out .api-docs
```

`--out` defaults to `.api-docs`. the folder looks like this:

```text
.api-docs/
  INDEX.md
  .swagger-lookup
  endpoints/<tag>/_INDEX.md
  endpoints/<tag>/GET__pets_id.json
  schemas/_INDEX.md
  schemas/<Name>.json
```

`INDEX.md` has the title, source, base url, auth, and a link to each tag. each tag index is one line per endpoint, and that line points at a json file with params, body, and responses. schema names in those lines (`body:Pet`, `-> Pet[]`) match files in `schemas/`. `schemas/_INDEX.md` maps every schema name to its file, since names like `Paged<Cat>` are saved as `Paged_Cat.json`.

filenames are ascii. `{id}` becomes `_id`. windows reserved names (`con`, `nul`, `com1`, and the rest) get a trailing `_`. two tags or schemas that would collide, including on a case-insensitive disk, get a numeric suffix.

there is no timestamp in the output. run sync again after a backend deploy. if the api did not change, `git diff` is empty. if it did, the diff is the endpoints and schemas that moved.

sync only deletes what it owns: `INDEX.md`, `endpoints/`, `schemas/`, and `.swagger-lookup`. if the output folder already has other files and no `.swagger-lookup` marker, sync stops. pass `--force` to write anyway. `--force` still does not delete those other files, and it stops if the folder already has its own `INDEX.md`, `endpoints/` or `schemas/`.

commit `.api-docs` if you want the agent and the diff. add this next to the mcp snippet, or instead of it:

```md
## backend api
- before asking about a backend endpoint, read `.api-docs/INDEX.md`, then the tag `_INDEX.md`, then the endpoint json.
- schema names in those files live in `.api-docs/schemas/` (see `.api-docs/schemas/_INDEX.md` for the file of each name).
- after a backend deploy, run `npx @dinesh-katariya/swagger-lookup sync <spec> --out .api-docs` and read the diff.
- only ask the backend team when the spec is missing something, is ambiguous, or looks wrong.
  write the question as: endpoint, what the spec says, what you expected, the question.
```

## options

| option | commands | |
| --- | --- | --- |
| `--out <dir>` | `sync` | output folder. default `.api-docs` |
| `--force` | `sync` | write even if the folder has files this tool did not create |
| `--tag <name>` | `search` | only this tag |
| `--limit <n>` | `search` | max results. default 25. must be a whole number ≥ 0 |
| `--depth <n>` | `show`, `schema` | how many levels of nested schemas to inline |
| `--name <name>` | `init` | mcp server name. default `api` |
| `--json` | `search`, `show`, `schema`, `audit` | print json |
| `-H, --header "Name: value"` | any command that fetches a url | extra request header. repeat the flag for several headers |
| `-h, --help` | | help |
| `-v, --version` | | version |

fetching a url waits at most 30 seconds and follows redirects.

## what it will not do

- it does not call your api. there is no "try this request" command.
- `$ref` values that point at another file or url are kept and marked `"external": true`. they are not downloaded. bundle the spec (for example with your existing openapi bundler) and point swagger-lookup at the bundle.
- a `$ref` cycle stops and comes back as `{"$ref": "Name"}` so a schema cannot expand forever.
- one process holds one spec. the mcp server's `reload_spec` replaces that spec. it does not watch the file for you.
- discovery tries a bounded set of candidate urls (the page's own config, then well-known paths). a spec at an unusual path needs the raw url.

## when something fails

| message | what to do |
| --- | --- |
| `no openapi/swagger spec found` | the page was not a spec and none of the usual paths were either. pass the raw spec url. |
| `could not load … (and no cached copy)` | the mcp server could not reach the url and has never fetched it successfully. check the url, the header, and the network. |
| `using the last cached copy` on stderr | the mcp server started from the previous good fetch. call `reload_spec` once the url is back. treat answers as possibly stale until then. |
| `file not found` | the local path is wrong relative to the directory you ran the command from. |
| `doesn't look like an openapi/swagger spec` | the file parsed, but it has no `openapi` or `swagger` field plus `paths`. |
| `the browser needs an interactive terminal` | you ran the browser in a pipe or a non-tty. use `search`, `show`, or `schema`. |
| `<folder> already has files that swagger-lookup didn't write` | pick another `--out` directory, or pass `--force`. |
| `<folder> has its own INDEX.md, … which sync would replace` | the folder has files with the names sync writes. pick another `--out` directory. |
| `no matches. try fewer words.` | drop a word, or run `api_overview` / open the browser and filter by tag. |

set `NO_COLOR=1` to turn off ansi color in the cli and the browser.
