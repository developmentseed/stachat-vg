# Development

How to run, check and host the stachat server. How code is written here is in [CODING_STANDARDS.md](CODING_STANDARDS.md).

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

`src/` holds the server, `view/` the map view that runs in the chat, `checks/` the tests. Node runs the TypeScript in `src/` and `checks/` directly. Vite bundles `view/` into one HTML file.

After a change to `view/`, run `npm run build` again. The server reads the built file on each request, so a new chat picks it up without a restart.

## Connect a local server

### Claude Desktop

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

### VS Code

Start the HTTP transport with `npm run serve`, then add it as in [CONNECT.md](CONNECT.md#vs-code-with-github-copilot) with the address `http://localhost:3002/mcp`. When the server's tool list changes, restart the server from "MCP: List Servers".

## Host

Sessions live in files on the server's own disk, so a hosted server must run as exactly one copy that stays on. A platform that starts several short-lived copies loses them.

Set `HOST` to `0.0.0.0`, `ALLOWED_HOSTS` to the public host name and `STACHAT_DATA_DIR` to a folder that outlives deploys. Build with `npm ci --include=dev` and `npm run build`, start with `npm run serve`. The server speaks plain HTTP, so the platform must put `https` in front of it. It then answers at `https://<host>/mcp`.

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
