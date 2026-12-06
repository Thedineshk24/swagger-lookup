# swagger-lookup

let your coding agent look things up in a swagger / openapi spec, instead of asking the backend team.

## why

our frontend and backend teams can't see each other's repos. the only thing we share is a swagger page.

so every backend question went like this: my agent asks me. i paste it in teams. the backend dev pastes it to his agent. his agent answers. he pastes it back. i paste it to my agent.

most of those answers were already in the swagger. but the spec is 2.8MB, far too big to hand to an agent.

swagger-lookup makes the spec searchable. the agent finds the one endpoint it needs and reads only that.

## install

needs node 18.3 or newer. no config file.

```bash
npx @dinesh-katariya/swagger-lookup --help
```

or install it:

```bash
npm install -g @dinesh-katariya/swagger-lookup
```

## quick start

```bash
npx @dinesh-katariya/swagger-lookup init https://your-api.com/swagger/index.html
```

this checks the spec and prints the exact setup for your agent.

you can pass:

- a raw spec url or a local file, json or yaml
- a swagger ui page url. the real spec is found automatically (asp.net, spring, fastapi, nestjs, go and django layouts)
- openapi 3.0, 3.1 or swagger 2.0

## browse it yourself

```bash
npx @dinesh-katariya/swagger-lookup https://your-api.com/openapi.json
```

opens a full-screen browser in your terminal. type to filter endpoints, the right side previews the one you're on, enter opens it in full.

| key | |
| --- | --- |
| type | filter endpoints |
| `↑` `↓` `pgup` `pgdn` | move |
| `enter` | open the endpoint |
| `ctrl+t` | filter by tag |
| `ctrl+y` | copy `METHOD /path` |
| `ctrl+r` | reload the spec |
| `esc` | clear the search, then quit |

the full walkthrough, including every command, mcp setup, and the file sync, is in [docs/usage.md](docs/usage.md).

## two ways to give it to your agent

### mcp server

```bash
claude mcp add my-api -s user -- npx -y @dinesh-katariya/swagger-lookup mcp https://your-api.com/openapi.json
```

on windows use `cmd /c npx` in place of `npx`. for cursor, vs code and others, `init` prints the `mcp.json` block. setup for each client is in [docs/usage.md](docs/usage.md).

the agent gets six tools: `api_overview`, `search_endpoints`, `list_endpoints`, `get_endpoint`, `get_schema`, `reload_spec`. responses stay small. huge nested schemas come back as `{"$ref": "Name"}` and the agent fetches them by name.

### files in your repo

```bash
npx @dinesh-katariya/swagger-lookup sync https://your-api.com/openapi.json --out .api-docs
```

one small file per endpoint, plus an index. commit the folder and every backend change shows up as a git diff. works with any agent, no mcp needed.

## commands

```bash
npx @dinesh-katariya/swagger-lookup search <spec> pet status        # find endpoints
npx @dinesh-katariya/swagger-lookup show   <spec> POST /pets        # one endpoint, readable (--json for raw)
npx @dinesh-katariya/swagger-lookup schema <spec> Pet               # one model
npx @dinesh-katariya/swagger-lookup audit  <spec>                   # documentation gaps
```

`audit` counts the things that make people ask questions: endpoints with no description, no error responses, errors that reuse the success schema, auth with no 401/403.

## limits

- `$ref`s that point to other files or urls are not followed. bundle the spec first if you need them.
- one spec per server. for several apis, add several servers with different names.
- it reads the spec, it never calls your api.
- it can only be as good as the spec. run `audit` to see how good that is.

## contributing

see [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm install
npm test
npm run build
```

## license

[MIT](LICENSE)
