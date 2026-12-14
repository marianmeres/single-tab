# Changelog

## Unreleased (1.0.0)

The first release.

### Added

- `createSingleTab(options)`: one working tab of a web app per browser. A tab claims a
  localStorage key once it works; every tab that claimed before it gives way for good.
  The newest launch wins, not the newest page load, so a reloaded older tab never takes
  over a newer one.
- The state as a Svelte-compatible store: `{ status, by, via }`, with `status`
  `"idle" | "active" | "taken-over" | "unavailable"`.
- `isLaunch` and `launchKey` options for apps that know better what a launch is.
- `simulateTakeover()` to see a taken-over tab without opening a second one.
- `parseClaim(raw)` and the `SIMULATED_TAB_ID` constant.
