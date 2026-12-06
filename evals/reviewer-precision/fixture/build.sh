#!/usr/bin/env bash
# Builds the reviewer-precision fixture in the current directory: main holds base/, the branch
# feature/loyalty-points adds change/ on top as one commit. Every arm's scaffold_script runs this.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -d "$here/base" ] && [ -d "$here/change" ] || { echo "fixture not found beside $0" >&2; exit 1; }
git init -q -b main
git config user.name "Fixture Author"
git config user.email fixture@example.invalid
git config commit.gpgsign false
cp -R "$here/base/." .
git add -A && git commit -qm "Ledger and an authenticated orders/paid webhook"
git checkout -qb feature/loyalty-points
cp -R "$here/change/." .
git add -A && git commit -qm "Credit loyalty points on paid orders"
