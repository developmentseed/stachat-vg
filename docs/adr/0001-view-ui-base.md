# 1. No component library for the view

Status: proposed, 2026-12-14

## Context

- View = one HTML file in chat host sandboxes
- Mostly generated code. Gaps: focus ring, dark mode, cut-off titles, consistency
- Question: would a library fix these and align with other EO frontends

Rules:

- Catalog text untrusted. Markdown/HTML only after sanitizing
- One file. Fonts/icons bundled or subset, no CDN
- Server fetches STAC, view gets data. View never fetches catalogs

## Options

Gzip added to the view's 163 kB, measured Dec 2026.

| Option | Meets rules | Added | Dark mode | Notes |
| --- | --- | --- | --- | --- |
| EOxElements | No | 123 kB stacinfo, 272 kB map | Yes | See below |
| `@teamimpact/veda-ui-blocks` | No | ~1 MB (built views 1.1-1.4 MB total) | No | Map fetches STAC in view (MapLibre). Legend, Card, Accordion worth copying |
| `@teamimpact/veda-ui` | No | large | No | React 18, styled-components, mapbox-gl, Node 24 |
| React + React Aria | Yes | 126 kB | DIY | Best accessible widgets |
| React + Radix | Yes | 103 kB | DIY | |
| Preact | Yes | 5 kB | DIY | No accessible widgets |
| Web Awesome 3 | Yes, local icons | 75-82 kB | Yes | |
| None | Yes | 0 | Host | Chosen |

EOxElements (`@eox/stacinfo` 1.3.0):

- `allowHtmlInCommonMark = this.allowHtml !== undefined` is always true, raw catalog HTML hits `unsafeHTML` ([main.js](https://github.com/EOX-A/EOxElements/blob/main/elements/stacinfo/src/main.js))
- Input is a URL only, so the view fetches
- Loads Inter + Material Symbols from external hosts on import, no opt-out ([addCommonStyleSheet.js](https://github.com/EOX-A/EOxElements/blob/main/utils/addCommonStyleSheet.js))
- Node 24 required

## Decision

No library. The view:

- Uses host style variables (`applyHostStyleVariables`, `@modelcontextprotocol/ext-apps`), USWDS colour tokens as CSS variable fallbacks
- Uses native elements (`button`, `details`, `input type="date"`), focus and contrast fixed by hand
- Keeps Leaflet
- Shows descriptions as plain text. Markdown, if added, sanitized first

## Consequences

- No new dependency, bundle unchanged
- Accessibility is on us. Native elements cover today's view
- Follows each host's look, no shared EO look

## Revisit when

- A widget native elements can't make accessible (swipe compare, date range, combobox): try React + React Aria
- EOxElements escapes catalog text, takes a record as data, allows skipping fonts: try `@eox/stacinfo` for the card
- A shared component kit for MCP views emerges
