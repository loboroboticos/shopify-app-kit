# shopify-app-kit

A Claude Code plugin for sessions that build Shopify apps. The repo root is the plugin root and its own
marketplace. Everything here is generic: a consumer's facts live in its own `.claude/shopify-app.json`.
This file is the repo's own always-loaded context (an unscoped `.claude/rules/` file); it is not plugin content
and never ships to a consumer, which is why it is not a root `CLAUDE.md` (the plugin validator rejects one there).

## The posture

- One source of truth per fact, kept honest by a test or a generator; never a second copy in prose.
- An addition names the consumer evidence that pulled it. A feature nobody asked for stays out.
- Removal is a first-class procedure (deprecate in one minor, delete in the next); the size budget in
  `ratchets.json` only ratchets down: `scripts/ratchet.mjs --check` fails over a ceiling or over 2% under it,
  `--write` lowers it, and a raise needs a `reason`.

## Private names never land here

No store handle, business name, product name, owner login or consumer repository appears in a file, a commit
message, an issue, a PR or a comment. `test/no-repo-literals.test.mjs` is the tripwire; it matches the private
terms by hash. It scans every file and the commit messages of the PR range
(`git log --format=%B origin/<base>..HEAD`), windowing each run of term characters at the hashed lengths and at 32;
a term's separator-free spelling is its own hash entry. `.github/workflows/secret-scan.yml` runs gitleaks over the PR's
commits (`.gitleaks.toml`). Refer to a consumer as "a consumer" or by its portfolio id.

## Commands

```bash
npm test                              # node --test "test/**/*.test.mjs", zero dependencies
claude plugin validate . --strict
claude plugin validate .claude-plugin/plugin.json --strict
claude plugin validate skills --strict
```

Every change under `skills/`, `agents/`, `hooks/`, `workflows/`, `schemas/`, `lessons/` or `.claude-plugin/`
bumps the version and gets a CHANGELOG line, and so does adding, removing or renaming a routine (the doctor reads
`routines/` beside it); a prompt edit, `templates/`, `test/` and the root files do not.

For every procedure (add, remove, re-sync the personas, release): `/kit-dev`.
