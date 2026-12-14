# 1. No component library for the view

Status: proposed, 2026-12-14

## Context

- View = one HTML file in chat host sandboxes
- Mostly generated code. Gaps: focus ring, dark mode, cut-off titles, consistency
- Question: would a library fix these

## Drivers

- Quality: accessibility, theming, dark mode, consistency
- Plus: an independent geo-focused library shared with other EO frontends

## Constraints

- Catalog text untrusted. Markdown/HTML only after sanitizing
- One file. Fonts/icons bundled or subset, no CDN
- Server fetches STAC, view gets data. View never fetches catalogs

## Decision

No library. The view:

- Uses host style variables (`applyHostStyleVariables`, `@modelcontextprotocol/ext-apps`), neutral `light-dark()` fallbacks when a host sends none
- Uses native elements (`button`, `details`, `input type="date"`), focus and contrast fixed by hand
- Keeps Leaflet
- Shows descriptions as plain text. Markdown, if added, sanitized first

## Consequences

- No new dependency, bundle unchanged
- Accessibility is on us. Native elements cover today's view
- Follows each host's look, no shared EO look

## Revisit when

- A widget native elements can't make accessible (swipe compare, date range, combobox): try React + React Aria
- An independent geo-focused library meets the constraints. Closest today: EOxElements, once it escapes catalog text, takes a record as data and allows skipping fonts
- A shared component kit for MCP views emerges

## Options considered

Gzip added to the view's 163 kB, measured Dec 2026.

| Option | Kind | Added | Dark mode | Why not |
| --- | --- | --- | --- | --- |
| EOxElements (`@eox/stacinfo` 1.3.0) | Geo library | 123 kB stacinfo, 272 kB map | Yes | Raw catalog HTML always allowed: `this.allowHtml !== undefined` is always true, constructor sets `false` ([main.js](https://github.com/EOX-A/EOxElements/blob/stacinfo-v1.3.0/elements/stacinfo/src/main.js)). Input is a URL only, so the view fetches. Loads Inter + Material Symbols from external hosts, no opt-out ([addCommonStyleSheet.js](https://github.com/EOX-A/EOxElements/blob/stacinfo-v1.3.0/utils/addCommonStyleSheet.js)). Node 24 |
| `@teamimpact/veda-ui-blocks` | Design system (React) | ~1 MB (built views 1.1-1.4 MB total) | No | Map fetches STAC in view (MapLibre). Themable at build time only (SCSS over USWDS core). Legend layout worth copying |
| USWDS / NASA HDS | Design system (CSS) | not measured alone (veda-ui-blocks' USWDS theme CSS is 128 kB) | No | Meets constraints with fonts inlined. Nothing geo-specific, light only, build-time theming |
| React + React Aria | Framework + headless widgets | 126 kB | DIY | Meets constraints. Best accessible widgets, no widget needs them yet |
| React + Radix | Framework + headless widgets | 103 kB | DIY | Meets constraints. Same as above |
| Preact | Framework | 5 kB | DIY | Meets constraints. No accessible widgets of its own |
