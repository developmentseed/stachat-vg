# stachat

An MCP App that puts STAC catalogs on a map inside a chat. Ask for a dataset, a place and a date in plain words. The chat opens one map view and keeps changing that same view as the conversation goes on.

Work in progress. The code is being added through pull requests.

Released under the [MIT license](LICENSE).

## Connect a chat

Steps for the chat apps this was tried with. These screens move often, so each one says when it was last checked.

### Claude Desktop, hosted server

Last checked 2026-12-03.

The server has to run at a public `https` address, with `ALLOWED_HOSTS` set to its host name, after `npm run build`.

1. Open the "Browse plugins" page and pick "Add custom connector"
2. Give it a name and the full address, `https://<host>/mcp`, or `https://<host>/mcp/<token>` when `MCP_PATH_TOKEN` is set
3. Leave the sign-in fields empty and add it
4. Turn the connector on in a new chat

### Claude Desktop, local server

Needs Node 22.18 or later, then `npm install` and `npm run build` in this folder. The build writes the view to `dist/view.html`, and the server reads it from there.

1. Open Settings, Developer, "Edit Config"
2. Add the entry below with the full path to `main.ts`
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

| Variable | Effect |
| --- | --- |
| `PORT` | Port of the HTTP transport, which also serves the views' event streams |
| `EVENTS_PORT` | Port of the views' event streams in stdio mode, 3003 when unset. The first copy of the server to start holds it, the others publish through it. Set another port if a different program uses 3003, or views never get updates |
| `STACHAT_DATA_DIR` | Folder for saved catalogs, cached summaries, sessions and selections, the source folder when unset |
| `MCP_PATH_TOKEN` | Moves the HTTP endpoint from `/mcp` to `/mcp/<token>`, so only people with the full address reach it |
| `ALLOWED_HOSTS` | Comma-separated host names the HTTP transport answers to, local ones only when unset |
| `STACHAT_FIXED_CATALOGS` | When set, the tools that add and remove catalogs are left out |

## Addresses a catalog read may request

A catalog hands the server more addresses to read, in its `data`, `next`, `child` and `self` links. The server requests one only when it is on the same origin as the catalog's saved address, or uses `https` on a public host. Plain `http`, other schemes such as `s3://` or `file:`, addresses with a user name or password, and hosts that are or resolve to a loopback, private, shared, link-local, unique local or unspecified address are skipped. Redirects are followed only to an address that passes the same rule, five at most. When a link is skipped, the reply says the list may be incomplete. The saved address itself is trusted, and `add_catalog` accepts any `https` address, so set `STACHAT_FIXED_CATALOGS` when chats must not reach a private network.
