# stachat

An MCP App that puts STAC catalogs on a map inside a chat. Ask for a dataset, a place and a date in plain words. The chat opens one map view and keeps updating it as the conversation goes on.

Work in progress. Released under the [MIT license](LICENSE).

## Run

Needs Node 22.18 or later.

```sh
npm install
npm run build        # writes the view to dist/view.html, which the server reads
npm run serve        # HTTP transport at http://localhost:3002/mcp
npm run serve:stdio  # stdio transport
npm run check        # tests and dead-code check
npm run typecheck
```

## Host

Sessions live in files on the server's own disk, so a hosted server must run as exactly one copy that stays on. A platform that starts several short-lived copies loses them.

Set `HOST` to `0.0.0.0`, `ALLOWED_HOSTS` to the public host name and `STACHAT_DATA_DIR` to a folder that outlives deploys. Build with `npm ci --include=dev` and `npm run build`, start with `npm run serve`. The server speaks plain HTTP, so the platform must put `https` in front of it. It then answers at `https://<host>/mcp`.

## Connect a chat

These screens move often, so each step list says when it was last checked.

### Claude Desktop, hosted server

Last checked 2026-12-03.

Put the server at a public `https` address as in [Host](#host).

1. Open "Browse plugins" and pick "Add custom connector"
2. Enter a name and the address `https://<host>/mcp`
3. Leave the sign-in fields empty and add it
4. Turn the connector on in a new chat

### Claude Desktop, local server

1. Build as in [Run](#run)
2. Open Settings, Developer, "Edit Config", and add the entry below with the full path to `src/main.ts`
3. Quit and reopen the app

```json
{
  "mcpServers": {
    "stachat": {
      "command": "node",
      "args": ["/full/path/to/stachat/src/main.ts", "--stdio"]
    }
  }
}
```

## Settings

All optional, read from the environment.

| Variable | Effect | Default |
| --- | --- | --- |
| `HOST` | Address the HTTP transport listens on | `127.0.0.1` |
| `PORT` | Port of the HTTP transport | `3002` |
| `STACHAT_DATA_DIR` | Folder for saved catalogs, cached summaries, sessions, selections and view updates | `data` |
| `MCP_PATH_TOKEN` | Moves the HTTP endpoint from `/mcp` to `/mcp/<token>` | unset |
| `ALLOWED_HOSTS` | Comma-separated host names the HTTP transport answers to | local only |
| `STACHAT_FIXED_CATALOGS` | When set, drops the `add_catalog` and `remove_catalog` tools. Set it when chats must not reach a private network, since `add_catalog` accepts any `https` address | unset |
