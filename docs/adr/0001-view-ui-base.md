---
status: proposed
date: 2026-12-14
decision-makers: repo maintainers
---

# No component library for the view

## Context and Problem Statement

The view is one HTML file shown in chat host sandboxes. Most of its code was generated, and it has gaps: faint focus ring, dark mode, cut-off titles, inconsistent styles.

Would a component library fix these, ideally an independent geo-focused one shared with other EO frontends?

## Decision Criteria

- Catalog text is untrusted. Markdown/HTML only after sanitizing
- One file. Fonts/icons bundled or subset, no CDN
- Server fetches STAC, view gets data. View never fetches catalogs
- Accessibility, theming, dark mode
- Bundle size (view is 163 kB gzip)
- Plus: independent and geo-focused

Sizes below are gzip added to the view, measured Dec 2026.

## Considered Options

### Option 1: EOxElements (`@eox/stacinfo` 1.3.0, `@eox/map`)

Pros:

- Independent, geo-focused, STAC-aware web components
- Dark mode

Cons:

- Raw catalog HTML always allowed: `this.allowHtml !== undefined` is always true, the constructor sets `false` ([main.js](https://github.com/EOX-A/EOxElements/blob/stacinfo-v1.3.0/elements/stacinfo/src/main.js))
- Input is a URL only, so the view fetches
- Loads Inter + Material Symbols from external hosts on import, no opt-out ([addCommonStyleSheet.js](https://github.com/EOX-A/EOxElements/blob/stacinfo-v1.3.0/utils/addCommonStyleSheet.js))
- 123 kB stacinfo, 272 kB map (OpenLayers)
- Node 24

### Option 2: `@teamimpact/veda-ui-blocks`

Pros:

- Props-only Legend, Card, Accordion
- Themable (SCSS themes)

Cons:

- Map blocks fetch STAC in the view (MapLibre)
- Theming at build time only (SCSS over USWDS core), no runtime variables, no dark mode
- Views built with it weigh 1.1-1.4 MB

### Option 3: USWDS / NASA HDS (CSS)

Pros:

- Tested accessible styles
- Fits the constraints with fonts inlined

Cons:

- Nothing geo-specific
- Light only, build-time theming
- Not measured alone (veda-ui-blocks' USWDS theme CSS is 128 kB)

### Option 4: React + React Aria or Radix

Pros:

- Best tested accessible widgets (React Aria)
- Fits the constraints

Cons:

- 126 kB (React Aria) or 103 kB (Radix)
- Dark mode is ours to build
- No widget in the view needs them yet

### Option 5: Preact

Pros:

- 5 kB

Cons:

- No accessible widgets of its own

### Option 6: No library

Pros:

- No new dependency, bundle unchanged
- Dark mode from the host's theme and `light-dark()`

Cons:

- Accessibility is on us

## Decision Outcome

Chosen option: "No library".

The view:

- Uses its own CSS variables with `light-dark()` values, following the host's light or dark theme (`applyDocumentTheme`). Variables are named like the host style variables but not taken from the host: their contrast and fonts are outside our control
- Uses native elements (`button`, `details`, `input type="date"`), focus and contrast fixed by hand
- Keeps Leaflet
- Shows descriptions as plain text. Markdown, if added, sanitized first

Rationale:

- Only option meeting every constraint at no size cost
- Native elements cover today's widgets

## Consequences

- Accessibility depends on review, not a library
- Follows each host's light or dark theme, not its palette or font. No shared EO look
- Revisit when:
  - Hosts publish style variables they keep accessible: apply them with `applyHostStyleVariables` (`@modelcontextprotocol/ext-apps`)
  - A widget native elements can't make accessible (swipe compare, date range, combobox): try React + React Aria
  - An independent geo-focused library meets the constraints. Closest today: EOxElements, once it escapes catalog text, takes a record as data and allows skipping fonts
  - A shared component kit for MCP views emerges
