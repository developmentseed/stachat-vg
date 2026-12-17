# Connect a chat

Add stachat as a remote MCP server at the [test server](README.md#try-it) address. These screens move often, so each client says when its steps were last checked.

## claude.ai

Last checked 2026-12-14, against Anthropic's [custom connector guide](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp).

1. Customize, Connectors, "+ Add", "Add custom connector"
2. Enter the address, "Continue", pick "No sign-in", "Add"
3. In a chat, "+", "Connectors", turn stachat on

On Team and Enterprise plans an owner adds it in Organization settings, Connectors.

## Claude Desktop

Last checked 2026-12-03.

1. "Browse plugins", "Add custom connector"
2. Enter a name and the address, leave sign-in empty, add it
3. Turn it on in a new chat

A prompt to sign in again means the address no longer answers. Remove the connector and add it at the current address.

## ChatGPT

Last checked 2026-12-17.

1. Open [plugins](https://chatgpt.com/plugins)
2. Select `Add` > `Add custom MCP server`
3. Fill out the form, including the MCP server address & `No authentication` option, and accept the terms

## VS Code with GitHub Copilot

Last checked 2026-12-14, against the [VS Code MCP servers guide](https://code.visualstudio.com/docs/copilot/customization/mcp-servers).

Run "MCP: Add Server", pick "HTTP", enter the address, name it `stachat`, pick "Copilot Global". Or add it to `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "stachat": { "type": "http", "url": "https://stachat-vg.onrender.com/mcp" }
  }
}
```

No map in the chat? Turn on the experimental `chat.mcp.apps.enabled` setting.
