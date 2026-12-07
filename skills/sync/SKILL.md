---
name: sync
description: Vendor the kit's guard hooks into this repo's .claude/hooks/kit/, stamp their version headers, record kit.version in .claude/shopify-app.json, and print the settings.json registration snippet. Use when adopting the kit in a repo or after upgrading the pinned kit version.
disable-model-invocation: true
allowed-tools: Read, Write, Edit, Grep, Glob, Bash(git rev-parse *), Bash(jq *), Bash(cp *), Bash(mkdir *), Bash(ls *), Bash(cat *), Bash(diff *), Bash(bash *), Bash(awk *)
---

# shopify-app-kit sync

Guards are vendored so they fire even when the plugin has not loaded; the plugin registers only preflight. This skill copies hooks, never edits their logic, and outside `.claude/` touches only `.github/`.

## Steps

1. **Preconditions.** In the consumer's checkout, `git rev-parse --show-toplevel` prints `<root>`, the directory
   every path below starts from. `<root>/.claude/shopify-app.json` exists and validates (`node "${CLAUDE_PLUGIN_ROOT}/hooks/preflight.mjs"` checks it). Read the kit version from `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`.
2. **Copy the hooks.** `mkdir -p "<root>/.claude/hooks/kit"`, then `cp "${CLAUDE_PLUGIN_ROOT}/hooks/lib.sh"
   "${CLAUDE_PLUGIN_ROOT}"/hooks/guard-*.sh "<root>/.claude/hooks/kit/"`. Show a `diff -r` before and after when files
   existed (local edits are lost by design). Then delete every `.claude/hooks/kit/guard-*.sh` with no counterpart
   under `${CLAUDE_PLUGIN_ROOT}/hooks/` (a guard the kit removed) together with its `settings.json` entry, and every file under
   `<root>/.github/kit/` and `kit-*.yml` under `<root>/.github/workflows/` whose second line carries the kit's version header and that the kit no longer ships (the gate, 0.24.0), and say
   which; a file there without that header is reported, never deleted (both places are the kit's, and the preflight fails one without it); the preflight reports such a copy as stale. Then `hooks/{pr-check,preflight}.mjs`,
   `scripts/changelog-watch.mjs` and `scripts/{ratchet,next}.mjs` (as `ratchet.mjs`, `next.mjs`) to `<root>/.github/kit/` and `hooks/kit-pr-check.yml` to `<root>/.github/workflows/` (`mkdir -p` both). A workflow that runs `changelog-watch.mjs` grants `issues: write` and `contents: read`.
   Tell the maintainer, word for word: "Require `shopify-app-kit/pr-check` with GitHub Actions as its source (the
   receipt gate is gone: drop `shopify-app-kit/review-gate` from the required checks). Any session can write its pass marker, and a PR that adds or edits a workflow could
   post the status from Actions, so it binds mistakes and sessions that follow instructions, not a hostile one."
3. **Stamp the headers.** Line 2 of every copied file is `# shopify-app-kit v<version>`. The kit ships them
   stamped; verify with `awk 'FNR==2 {print FILENAME ": " $0}' "<root>"/.claude/hooks/kit/*.sh "<root>"/.github/kit/*.mjs
   "<root>"/.github/workflows/kit-*.yml`; fix any that differ (consumers' tripwires compare it with `kit.version`).
4. **Record the version.** Edit the manifest in place (the Edit tool, never a `jq` rewrite, which reformats the
   file): set `kit.version` to the plugin version and, when `$schema` is present, point its ref at the tag
   (`…/shopify-app-kit/v<version>/schemas/shopify-app.v1.schema.json`); the preflight reports either one stale. A
   leftover `review.independentFor` array (removed in 0.24.0) moves to `review.guarded`, old key deleted.
5. **Print the registration snippet** and ask the user to merge it into `<root>/.claude/settings.json` when
   `hooks.PreToolUse` does not already register the guards: one entry per `guard-*.sh`
   copied under `Bash`, the GitHub MCP entry and preflight under `SessionStart`; none for `lib.sh`. An upgrade
   adds new entries and `"onFailure": "block"` (Claude Code 2.1.295+) by hand.
   Add each template `permissions.deny` rule not already there (keep every existing entry); per `deploy.protectedWorkflows` entry `<w>`
   add `Bash(*gh workflow run*<w>*)` and, for a file name or path, `Bash(*actions/workflows/<base>/dispatches*)` (`<base>` is the name without its directory; a display name or id gets only the first rule). Print `templates/setup-script.sh` for approval.

   ```json
   { "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.github/kit/preflight.mjs\" --hook" } ] } ], "PreToolUse": [
     { "matcher": "Bash", "hooks": [
         { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/kit/guard-shopify-cli.sh\"", "onFailure": "block" },
         { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/kit/guard-protected-branch.sh\"", "onFailure": "block" },
         { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/kit/guard-package-manager.sh\"", "onFailure": "block" },
         { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/kit/guard-migrations.sh\"", "onFailure": "block" }
     ] },
     { "matcher": "mcp__.*github.*", "hooks": [ { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/kit/guard-protected-branch.sh\"", "onFailure": "block" } ] }
   ] } }
   ```

6. **Verify.** The deny rules refuse any command whose text holds a denied phrase, so build one from parts. Feed each
   vendored guard a blocked and an allowed case as tool-call JSON, e.g. `a=deploy; printf '{"tool_name":"Bash","tool_input":{"command":"%s"},"cwd":"%s"}' "shopify app $a" "<root>" | bash "<root>/.claude/hooks/kit/guard-shopify-cli.sh"; echo "exit $?"`
   (2 blocked, 0 allowed). Blocked, then allowed: `shopify app $a` with `a=deploy`, `npm run build`; `git push origin
   <protected>`, `git status`; `pnpm install` in an `npm` directory, its own manager's install; `npx prisma migrate $r`
   with `r=reset`, then `r=status`. MCP: `{"tool_name":"mcp__github__merge_pull_request",
   "tool_input":{"owner":"o","repo":"r","pullNumber":1},"cwd":"<root>"}` through `guard-protected-branch.sh` exits 2. Then run `node <root>/.github/kit/preflight.mjs`: no failure.
7. **Commit** `.claude/hooks/kit/`, `.github/kit/`, the `kit-*.yml` workflows, the manifest and settings (`chore: sync
   shopify-app-kit v<version> hooks`); open a PR to `branches.default`.
