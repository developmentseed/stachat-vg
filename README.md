# stachat

Explore STAC catalogs on a map inside a chat. Ask for a dataset, a place and a day in plain words. The chat opens one map view and keeps it in step with the conversation. Pick a collection on the map and ask about it.

Work in progress.

## Try it

Connect your chat to the test server, with the steps in [CONNECT.md](CONNECT.md):

```text
https://stachat-vg.onrender.com/mcp
```

This is a public server with no guarantee of uptime. Its address may change or go away without notice.

## Examples

- "What datasets are in this catalog?"
- "Find datasets about nitrogen dioxide"
- "Show NO₂ over China in January 2020"
- "Same map, February 2020"
- "Now show Europe"
- "Go back to the list"
- Pick a collection on the map, then: "What does this one measure?"

Starts on [NASA VEDA](https://openveda.cloud/api/stac).

## Develop

Run, check and host the server: [DEVELOPMENT.md](DEVELOPMENT.md).

## License

[MIT license](LICENSE)
