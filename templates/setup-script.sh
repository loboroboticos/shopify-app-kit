#!/usr/bin/env bash
# setup-script.sh (shopify-app-kit template)
# The setup script of the cloud environment this repo's sessions run in; paste it into the environment's setup
# field (`/shopify-app-kit:sync` prints it for that approval). It runs as root when a container is built fresh, after
# the clone and before the session starts. It installs each directory of `packageManagers` in
# .claude/shopify-app.json without running dependency scripts (skipping a directory that is absent), then the kit
# release tagged v<kit.version>. Reads: `packageManagers`, `kit.version`. Guarded by test/templates.test.mjs.
set -uo pipefail

# Reads the manifest with node, which every Shopify app has: prints "<dir> <manager>" per entry, then the kit version.
read_manifest() {
  node -e '
    const m = JSON.parse(require("fs").readFileSync(".claude/shopify-app.json", "utf8"));
    for (const [d, pm] of Object.entries(m.packageManagers ?? {})) console.log(`dir ${d} ${pm}`);
    console.log(`kit ${m.kit?.version ?? ""}`);
  '
}

# Run from the checkout root; a clone with other repositories beside it starts one level up.
[ -f .claude/shopify-app.json ] || cd "$(ls -d ./*/ 2>/dev/null | while read -r d; do [ -f "$d.claude/shopify-app.json" ] && echo "$d" && break; done)" || exit 1

kit=""
while read -r kind a b; do
  case "$kind" in
    dir)
      [ -d "$a" ] || { echo "setup: $a is absent, skipped"; continue; }
      case "$b" in
        npm) (cd "$a" && npm ci --ignore-scripts) ;;
        pnpm) (cd "$a" && corepack enable >/dev/null 2>&1; pnpm install --frozen-lockfile --ignore-scripts) ;;
      esac || echo "setup: $b install in $a failed" ;;
    kit) kit="$a" ;;
  esac
done < <(read_manifest)

if [ -n "$kit" ] && command -v claude >/dev/null 2>&1; then
  claude plugin marketplace add "loboroboticos/shopify-app-kit#v$kit" \
    && claude plugin install -y shopify-app-kit@shopify-app-kit \
    || echo "setup: shopify-app-kit v$kit install failed"
else
  echo "setup: no kit.version in .claude/shopify-app.json, or no claude CLI; the kit is not installed"
fi
exit 0
