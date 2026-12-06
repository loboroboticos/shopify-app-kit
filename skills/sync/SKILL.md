---
name: sync
description: Vendor the kit's guard hooks into this repo's .claude/hooks/kit/, stamp their version headers, record kit.version in .claude/shopify-app.json, and print the settings.json registration snippet. Use when adopting the kit in a repo or after upgrading the pinned kit version.
disable-model-invocation: true
allowed-tools: Read, Write, Edit, Grep, Glob, Bash(git rev-parse *), Bash(jq *), Bash(cp *), Bash(mkdir *), Bash(ls *), Bash(cat *), Bash(diff *), Bash(bash *), Bash(awk *)
---

# shopify-app-kit sync

Guards are vendored so they fire even when the plugin has not loaded (a fresh clone, a session without the
marketplace); the plugin registers only the SessionStart doctor and preflight. This skill copies the hooks, never
edits their logic, and touches nothing outside `.claude/` but pr-check, the review gate and preflight in `.github/`.

## Steps

1. **Preconditions.** In the consumer's checkout, `git rev-parse --show-toplevel` prints `<root>`, the directory
   every path below starts from. `<root>/.claude/shopify-app.json` exists and validates (run the `doctor` skill if
   unsure). Read the kit version from `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`.
2. **Copy the hooks.** `mkdir -p "<root>/.claude/hooks/kit"`, then
   `cp "${CLAUDE_PLUGIN_ROOT}/hooks/lib.sh" "${CLAUDE_PLUGIN_ROOT}"/hooks/guard-*.sh "<root>/.claude/hooks/kit/"`.
   When files already existed, show a `diff -r` before and after so local edits are noticed (they are lost by
   design: the kit is the source of truth; repo-specific behaviour belongs in the manifest). Then delete every
   `.claude/hooks/kit/guard-*.sh` with no counterpart under `${CLAUDE_PLUGIN_ROOT}/hooks/` (a guard the kit
   removed) together with its `settings.json` entry, and say which; the doctor reports such a copy as stale. Then `hooks/{pr-check,review-gate,preflight}.mjs` to `<root>/.github/kit/` and `hooks/kit-{pr-check,review-gate}.yml` to
   `<root>/.github/workflows/` (`mkdir -p` both); tell the maintainer to require `shopify-app-kit/pr-check` (the review gate is deprecated).
3. **Stamp the headers.** Line 2 of every copied file is `# shopify-app-kit v<version>`. The kit ships them
   stamped; verify with `awk 'FNR==2 {print FILENAME ": " $0}' "<root>"/.claude/hooks/kit/*.sh`
   and `awk 'FNR==2' "<root>"/.github/kit/*.mjs "<root>"/.github/workflows/kit-*.yml`; fix any that differ.
   Consumers' tripwire tests compare this line with the manifest's `kit.version`.
4. **Record the version.** Edit the manifest in place (the Edit tool, never a `jq` rewrite, which reformats the
   file): set `kit.version` to the plugin version and, when `$schema` is present, point its ref at the tag
   (`…/shopify-app-kit/v<version>/schemas/shopify-app.v1.schema.json`). The doctor reports either one stale. A `review.independentFor` array moves to `review.guarded`, old key deleted.
5. **Print the registration snippet** and ask the user to merge it into `<root>/.claude/settings.json`
   when `hooks.PreToolUse` does not already register the guards (the doctor reports this): one entry per
   `guard-*.sh` copied under `Bash`, the GitHub MCP entry and preflight under `SessionStart`; none for `lib.sh`. A consumer
   upgrading adds a new entry, and `"onFailure": "block"` to each existing one (Claude Code 2.1.295+), by hand; the
   doctor reports a vendored guard neither settings file registers, a missing MCP entry, and one without `onFailure`.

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

6. **Verify.** Feed each vendored guard a blocked and an allowed case as tool-call JSON, e.g.
   `printf '{"tool_name":"Bash","tool_input":{"command":"%s"},"cwd":"%s"}' "shopify app deploy" "<root>" | bash "<root>/.claude/hooks/kit/guard-shopify-cli.sh"; echo "exit $?"`
   (2 blocked, 0 allowed). Blocked, then allowed: `shopify app deploy` (config-required deploy policy), `npm run
   build`; `git push origin <protected>`, `git status`; `pnpm install` in an `npm` directory, its own manager's
   install; `npx prisma migrate reset`, `npx prisma migrate status`. MCP: `{"tool_name":"mcp__github__merge_pull_request",
   "tool_input":{"owner":"o","repo":"r","pullNumber":1},"cwd":"<root>"}` through `guard-protected-branch.sh` exits 2. Then run the
   `doctor` skill and confirm it reports no drift.
7. **Commit** `.claude/hooks/kit/`, `.github/kit/`, the two `kit-*.yml` workflows, the manifest and settings on a branch (`chore:
   sync shopify-app-kit v<version> hooks`) and open a PR to `branches.default`, never a protected branch. That PR
   touches the gate, so it needs `/shopify-app-kit:independent-review` (`skills/review/references/receipt.md`).
