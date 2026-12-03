# stachat

An MCP App that puts STAC catalogs on a map inside a chat. Ask for a dataset, a place and a date in plain words. The chat opens one map view and keeps changing that same view as the conversation goes on.

Work in progress. The code is being added through pull requests.

## Settings

All optional, read from the environment.

| Variable | Effect |
| --- | --- |
| `PORT` | Port of the HTTP transport |
| `STACHAT_DATA_DIR` | Folder for saved catalogs and cached summaries, the source folder when unset |
| `MCP_PATH_TOKEN` | Moves the HTTP endpoint from `/mcp` to `/mcp/<token>`, so only people with the full address reach it |
| `ALLOWED_HOSTS` | Comma-separated host names the HTTP transport answers to, local ones only when unset |
| `STACHAT_FIXED_CATALOGS` | When set, the tools that add and remove catalogs are left out |
