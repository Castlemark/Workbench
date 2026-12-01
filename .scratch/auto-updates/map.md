# Desktop updates

## Decisions so far

- The user superseded self-update on every platform with [release notifications and manual installation](spec.md#revised-scope-notifications-only). [05](issues/05-macos-release-notification.md) now covers all supported desktop distributions, with no blocker. Do not merge the discarded installer work.
- [05: Desktop release notifications](issues/05-macos-release-notification.md#answer) is resolved. The shared notification check and renderer journey passed with simulated releases.

- Before the scope change, [02: macOS feasibility](issues/02-macos-self-update-feasibility.md#answer) did not prove an ad-hoc-signed upgrade under normal Gatekeeper enforcement. That research is retained for reference and does not gate notification support.
