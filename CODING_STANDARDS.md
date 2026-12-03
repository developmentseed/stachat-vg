# Coding Standards

How code in this repo is written. Reviewers, human and agent, check changes against this file. Rules are added here by the pull request that brings the code they apply to.

## Comments

Default is no comment.

| The comment would | Do this instead |
| --- | --- |
| Repeat what the code shows | Rename until the code says it |
| Explain a hack, a shortcut, "for now" or a TODO | Fix the code, or open an issue |
| Describe code or behaviour that no longer holds | Delete it |

Allowed, one line each

- An outside constraint the code cannot express, such as a host quirk, an API limit or an upstream bug, with its URL when there is one
- A tool directive with its reason on the same line

Comments describe behaviour, not exact values. Never commented-out code, section banners or bare issue numbers. Link an issue with its full URL.

## Exports

An unused export loses `export` until a second file needs it. `npm run check` enforces this with `fallow dead-code`.

## Private references

Code, comments, commit messages and pull request bodies name no people and link no private trackers, repositories or documents.

## Commits and pull requests

- Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`), short and factual, no emojis
- Issue-closing keywords go in the pull request body, never in commit messages
- A pull request has one concern. Its body states the problem, the acceptance criteria and the changes, since the review bot reads only the body and the diff
- Changes to `.github/workflows/` go in their own pull request, which the review bot does not review
