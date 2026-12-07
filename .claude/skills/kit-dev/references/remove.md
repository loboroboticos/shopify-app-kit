# Remove a skill, agent, hook or workflow

Removal is a two-minor procedure, so a consumer meets a warning before a gap. Nothing is ever deleted in the
same version that deprecates it.

1. **Deprecate, in one minor.** The artifact stays and works. A skill or agent gets `Deprecated: <replacement or
   reason>.` as the first sentence of its `description` (the "Use when" clause stays, so the parity tests pass).
   A guard gets `# Deprecated: <replacement or reason>.` as line 3 of its header. A workflow says it in `meta.description`. The CHANGELOG entry lists it under `### Deprecated`.
2. **Delete, in the next minor.** Remove the file and everything that names it: its README rows, its test cases,
   the `sync` snippet (derived from `hooks/guard-*.sh`, so it follows), `templates/.claude/settings.json` for a guard. Consumers' vendored copies are removed by the
   next `sync` (its stale-copy step) and reported as stale by the preflight until then. The CHANGELOG entry lists
   the removal under `### Removed`, with the version that deprecated it.
3. **A lesson whose only home was the removed file** moves to another home that a session reads, or leaves with
   the file; the CHANGELOG entry names it and `git log` keeps the text.

A removal PR bumps the version like any change under a plugin-visible path.
