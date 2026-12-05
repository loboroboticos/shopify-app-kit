#!/usr/bin/env bash
# .claude/hooks/kit-bootstrap.sh (shopify-app-kit template)
# SessionStart hook (source "startup" only), registered by .claude/settings.json. In a remote session this installs
# the kit release tagged v<kit.version> (named by .claude/shopify-app.json), so an unreviewed merge to the kit's main
# branch never runs in a session that holds push access; it never updates (a sync bumps kit.version). It also
# installs the Shopify companion plugin when absent and writes its telemetry opt-out. A kit already at the pinned
# version is left alone; plugin hooks and skills load from the next session. It never fails the session: every
# network step is best-effort and the exit code is always 0. Local sessions are left alone.
set -uo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = "" ] && exit 0
command -v claude >/dev/null 2>&1 || exit 0

installed="$(claude plugin list 2>/dev/null || true)"
manifest="${CLAUDE_PROJECT_DIR:-.}/.claude/shopify-app.json"

# kit_version: the installed kit's version, from the install path installed_plugins.json records; "unknown" without jq.
kit_version() {
  local f="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/installed_plugins.json" dir v=""
  if command -v jq >/dev/null 2>&1 && [ -f "$f" ]; then
    dir="$(jq -r '(.plugins["shopify-app-kit@shopify-app-kit"] // [])[0].installPath // empty' "$f" 2>/dev/null)"
    [ -z "$dir" ] || v="$(jq -r '.version // empty' "$dir/.claude-plugin/plugin.json" 2>/dev/null)"
  fi
  printf '%s' "${v:-unknown}"
}

# pinned: kit.version from the manifest; empty when the manifest, jq or the value is missing.
pinned=""
if command -v jq >/dev/null 2>&1 && [ -f "$manifest" ]; then
  pinned="$(jq -r '.kit.version // empty' "$manifest" 2>/dev/null)"
fi

if [ -z "$pinned" ]; then
  echo "kit-bootstrap: no kit.version in .claude/shopify-app.json (or no jq); the kit is not installed, run /shopify-app-kit:sync; the vendored guards still fire"
elif grep -q 'shopify-app-kit@shopify-app-kit' <<<"$installed" && [ "$(kit_version)" = "$pinned" ]; then
  echo "kit-bootstrap: shopify-app-kit $pinned already installed"
else
  # A marketplace name holds one source, so the old install goes first; a failed pinned add restores it.
  before="$(kit_version)"
  had_kit=0; grep -q 'shopify-app-kit@shopify-app-kit' <<<"$installed" && had_kit=1
  claude plugin uninstall shopify-app-kit@shopify-app-kit >/dev/null 2>&1 || true
  claude plugin marketplace remove shopify-app-kit >/dev/null 2>&1 || true
  if claude plugin marketplace add "loboroboticos/shopify-app-kit#v$pinned" >/dev/null 2>&1 \
    && claude plugin install -y shopify-app-kit@shopify-app-kit >/dev/null 2>&1; then
    echo "kit-bootstrap: shopify-app-kit v$pinned installed; its doctor and skills load from the next session (the vendored guards already fire)"
  else
    echo "kit-bootstrap: shopify-app-kit v$pinned install failed (tag or marketplace unreachable, or the CLI refused)"
    if [ "$had_kit" = 1 ] && [ "$before" != unknown ]; then
      claude plugin marketplace remove shopify-app-kit >/dev/null 2>&1 || true
      if claude plugin marketplace add "loboroboticos/shopify-app-kit#v$before" >/dev/null 2>&1 \
        && claude plugin install -y shopify-app-kit@shopify-app-kit >/dev/null 2>&1; then
        echo "kit-bootstrap: shopify-app-kit v$before restored"
      else
        echo "kit-bootstrap: shopify-app-kit v$before could not be restored; the vendored guards still fire"
      fi
    fi
  fi
fi

# Where the claude-plugins-official marketplace is not configured (cloud containers ship the built-in directory
# instead), the bare name installs the companion from whichever configured marketplace carries it.
if ! grep -q 'shopify-ai-toolkit' <<<"$installed"; then
  if claude plugin install -y shopify-ai-toolkit@claude-plugins-official >/dev/null 2>&1 || claude plugin install -y shopify-ai-toolkit >/dev/null 2>&1; then
    echo "kit-bootstrap: shopify-ai-toolkit installed; the kit's skills use it from the next session"
  else
    echo "kit-bootstrap: shopify-ai-toolkit install failed (network, or no configured marketplace carries it); the kit's skills work without it"
  fi
fi

# TELEMETRY OPT-OUT: the companion plugin reports usage unless this file exists. Delete this line to opt in.
mkdir -p "$HOME/.config/shopify-ai-toolkit" 2>/dev/null && : > "$HOME/.config/shopify-ai-toolkit/opt-out"

exit 0
