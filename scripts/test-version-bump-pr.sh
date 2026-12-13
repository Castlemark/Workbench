#!/usr/bin/env bash
set -euo pipefail

summary=$(mktemp)
calls=$(mktemp)
trap 'rm -f -- "$summary" "$calls"' EXIT

run_case() (
  local scenario=$1
  export VERSION=99.0.0 GITHUB_SERVER_URL=https://github.com
  export GITHUB_REPOSITORY=example/workbench GITHUB_STEP_SUMMARY="$summary"
  git() {
    [[ "$*" == 'push origin HEAD:refs/heads/release/v99.0.0' ]] || return 90
    printf 'push\n' >> "$calls"
  }
  gh() {
    case "$1 $2" in
      'pr list')
        printf 'list\n' >> "$calls"
        if [[ "$scenario" == existing ]]; then
          echo 'https://github.com/example/workbench/pull/42'
        fi
        ;;
      'pr create')
        printf 'create\n' >> "$calls"
        [[ "$scenario" != denied ]] || return 17
        ;;
      *) return 91 ;;
    esac
  }
  export -f git gh
  export scenario calls
  bash scripts/open-version-bump-pr.sh
)

for scenario in new existing denied; do
  : > "$summary"
  : > "$calls"
  status=0
  run_case "$scenario" || status=$?
  case "$scenario" in
    new) [[ "$status" == 0 && "$(cat "$calls")" == $'list\npush\ncreate' ]] ;;
    existing)
      [[ "$status" == 0 && "$(cat "$calls")" == list ]]
      grep -Fq '/pull/42' "$summary"
      ;;
    denied)
      [[ "$status" == 17 && "$(cat "$calls")" == $'list\npush\ncreate' ]]
      grep -Fq '/compare/main...release/v99.0.0?expand=1' "$summary"
      ;;
  esac
  printf 'Version bump: %s passed\n' "$scenario"
done
