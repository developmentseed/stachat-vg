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

## Connect a chat

These screens move often, so each step list says when it was last checked.

### Claude Desktop, hosted server

Last checked 2026-12-03.

Build and start the server as in [Run](#run), at a public `https` address, with `ALLOWED_HOSTS` set to its host name.

1. Open "Browse plugins" and pick "Add custom connector"
2. Enter a name and the address `https://<host>/mcp`
3. Leave the sign-in fields empty and add it
4. Turn the connector on in a new chat

### Claude Desktop, local server

1. Build as in [Run](#run)
2. Open Settings, Developer, "Edit Config", and add the entry below with the full path to `main.ts`
3. Quit and reopen the app

```json
{
  "mcpServers": {
    "stachat": {
      "command": "node",
      "args": ["/full/path/to/stachat/main.ts", "--stdio"]
    }
  }
}
```

## Settings

All optional, read from the environment.

| Variable | Effect | Default |
| --- | --- | --- |
| `PORT` | Port of the HTTP transport and the views' event streams | `3002` |
| `EVENTS_PORT` | Port of the views' event streams in stdio mode. The first server copy to start holds it, the others publish through it. Change it if another program uses the port, or views never update | `3003` |
| `STACHAT_DATA_DIR` | Folder for saved catalogs, cached summaries, sessions and selections | source folder |
| `MCP_PATH_TOKEN` | Moves the HTTP endpoint from `/mcp` to `/mcp/<token>` | unset |
| `ALLOWED_HOSTS` | Comma-separated host names the HTTP transport answers to | local only |
| `STACHAT_FIXED_CATALOGS` | When set, drops the `add_catalog` and `remove_catalog` tools. Set it when chats must not reach a private network, since `add_catalog` accepts any `https` address | unset |
