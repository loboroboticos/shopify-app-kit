# Adding to the kit

## Add a guard hook

1. Create `hooks/guard-<thing>.sh` starting with `#!/usr/bin/env bash` and, on line 2, `# shopify-app-kit v<version>`
   (the header test enforces this; consumers' tripwires compare it with `kit.version`).
2. Set `KIT_HOOK_NAME=guard-<thing>` and source `lib.sh` from `$(dirname "${BASH_SOURCE[0]}")`, so the same file
   works from the plugin and from a consumer's `.claude/hooks/kit/`, then call `kit_fail_closed_on_exit` on the next
   line (`test/hooks.test.mjs` checks it), so a failure of the guard itself blocks. Write for bash 3.2, macOS's
   `/bin/bash` (CI runs the hook tests with it): no `mapfile` or associative arrays, and `${a[@]+"${a[@]}"}` for an
   array that may be empty under `set -u`.
3. Exit 0 early for commands that cannot be relevant; resolve the manifest; fail closed (`block`) when it is missing,
   when jq is missing (pre-filter on `kit_raw_words`, the program and its verb as words in order such as
   `*" git "*" push "*`, never on the whole payload: #38), or when a path cannot be read literally. Read policies
   from the manifest, never hardcode.
4. Use `kit_walk_commands "$cmd" callback` for anything that depends on the effective directory.
5. Add cases to `test/hooks.test.mjs` (both fixtures, blocked and allowed, prose false positives) and document the
   manifest keys it reads in the README's manifest contract. New manifest keys go into the schema additively.
6. Register it everywhere a consumer learns the guard list: the `sync` skill's settings snippet and its "one entry
   per guard" sentence, the README's "What you get" table and adoption snippet,
   `templates/.claude/settings.json` (`test/templates.test.mjs` asserts it registers exactly the guards under
   `hooks/`), and a line in `templates/CLAUDE.md`'s hard constraints. `apply-overlay.mjs` vendors `guard-*.sh` by
   glob, so it lists no guard by name.

## Add a skill

Create `skills/<name>/SKILL.md` with frontmatter `name` (= directory), `description` (≤ 1024 chars, includes
"Use when"), optional `allowed-tools`, and `disable-model-invocation: true` for skills that only a person should
invoke. Reference consumer files
by their path in the repo, through the `<root>` that `git rev-parse --show-toplevel` prints in a shell line, and
kit files as `${CLAUDE_PLUGIN_ROOT}/...`. `test/skills-parity.test.mjs` checks the frontmatter and fails a SKILL.md
that uses the project-directory variable in braces, which the loader fills with the session's launch directory.

Every SKILL.md stays at or under 60 lines (the parity test enforces it); numbered steps that read the manifest first,
with the depth in `skills/<name>/references/<topic>.md`: plain markdown, no frontmatter, one `#`
title, `##` sections, and a final `Sources: app-1 (...); app-2 (...).` line naming labels from `lessons/README.md`'s
Sources table. Every reference file must be linked from its SKILL.md (the parity test enforces it).

A skill that must do the same thing every time (copy, substitute, validate) puts the mechanics in
`skills/<name>/scripts/` as `.mjs` (node: builtins only) or `.sh` files, each starting with a comment that names
the file and what it does, linked from the SKILL.md, and covered by a test that runs it against a fixture
(`test/new-app.test.mjs` for `skills/new-app/scripts/`). The parity test syntax-checks every script. `kit-dev`'s own references are maintainer procedures, not lessons: they
carry no `Sources:` line (the parity test exempts them).

## Add an agent or workflow

Put agents in `agents/<name>.md` (frontmatter `name` = file name, `description` containing "Use when", `tools`,
`disallowedTools: Edit, Write, NotebookEdit`). Review agents stay read-only (`test/agents-parity.test.mjs` rejects
Write/Edit tools) and generic: the orchestrating skill or workflow passes the base, changed files and intent in the
prompt, and the agent reads the manifest and keys its checks to manifest sections rather than to any repo. The specialist
agents also keep the headings, the standing clause and the finding rules the parity test asserts.

Put workflows in `workflows/<name>.js`: plain JavaScript (no TypeScript, no imports, no `Date.now`), the first
statement a pure-literal `export const meta = { name, description, whenToUse, phases }` with `name` = file name
and a `whenToUse` containing "Use when"; only `.js` is loaded (`.mjs`/`.ts` are skipped). Launch kit agents with
`agent(prompt, { agentType: 'shopify-app-kit:<agent>', schema })`; every such name must exist under `agents/`.
`test/workflows-parity.test.mjs` checks the meta, the phase titles and the agent names, and
`test/workflows-run.test.mjs` runs the script under a stub runtime with canned reviewer output, so add a case there
for any new branch of logic. Any addition under `agents/`, `hooks/`, `skills/`, `schemas/`, `workflows/`,
`lessons/` or `.claude-plugin/` requires a version bump (CI enforces it on PRs to `main`).
