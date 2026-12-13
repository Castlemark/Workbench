#!/usr/bin/env bash
set -euo pipefail

branch="release/v${VERSION:?}"
release="${GITHUB_SERVER_URL:?}/${GITHUB_REPOSITORY:?}"
recovery="$release/compare/main...$branch?expand=1"
: "${GITHUB_STEP_SUMMARY:?}"
trap 'printf "Release is already published; the version bump still needs attention. [Open or inspect the PR](%s).\n" "$recovery" >> "$GITHUB_STEP_SUMMARY"' ERR
existing="$(gh pr list --base main --head "$branch" --state all --json state,url \
  --jq '[.[] | select(.state == "OPEN" or .state == "MERGED")][0].url // empty')"
if [[ -n "$existing" ]]; then
  printf 'Version bump already has a [pull request](%s).\n' "$existing" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
git push origin "HEAD:refs/heads/$branch"
gh pr create --base main --head "$branch" \
  --title "Release Workbench v$VERSION" \
  --body "Record the version of the already published [desktop release]($release/releases/tag/v$VERSION)."
