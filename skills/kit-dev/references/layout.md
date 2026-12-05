# Layout

| Path | Purpose |
| --- | --- |
| `hooks/lib.sh` | shared bash: manifest resolution, `block()`, path helpers, command walker with cd tracking |
| `hooks/guard-*.sh` | PreToolUse guards, vendored into consumers by `/shopify-app-kit:sync` |
| `hooks/review-gate.mjs`, `hooks/kit-review-gate.yml` | the review receipt and the CI gate, vendored by `sync` to `.github/kit/` and `.github/workflows/`; `test/review-gate.test.mjs` |
| `hooks/doctor.sh`, `hooks/preflight.mjs` | the SessionStart briefing and the surface probe (the manifest's `preflight`, vendored by `sync` to `.github/kit/`), the two hooks `hooks/hooks.json` registers; `test/preflight.test.mjs` |
| `schemas/` | the manifest JSON Schema; `test/schema.test.mjs` pins the draft and that only the top level is closed |
| `skills/<name>/SKILL.md` | skills; `test/skills-parity.test.mjs` holds the frontmatter, the line cap and the links |
| `skills/<name>/references/*.md` | depth for a skill (plain markdown, no frontmatter, ends with a `Sources:` line); the SKILL.md links each |
| `skills/<name>/scripts/*.{mjs,sh}` | zero-dependency scripts a skill runs, each linked from its SKILL.md and syntax-checked by the parity test; `test/new-app.test.mjs` exercises `new-app`'s against a stand-in template |
| `agents/<name>.md` | review subagents launched by the `review` skill and the review roster; read-only, manifest-aware |
| `workflows/<name>.js` | Workflow scripts (plain JavaScript, `export const meta` first) that orchestrate the agents; loaded as `/shopify-app-kit:<name>`; `test/workflows-parity.test.mjs` iterates them |
| `lessons/README.md` | the extraction discipline and the source labels `test/skills-parity.test.mjs` reads; the lessons' text lives in reference files and agent sections |
| `templates/` | the repo shell a new app starts from; every file listed in `templates/README.md` with its placeholders; `test/templates.test.mjs` |
| `labels.json`, `scripts/sync-labels.mjs` | the label set (with the `ladder` array) and the script that applies it with `gh label create --force`; `test/labels.test.mjs` |
| `routines/<name>.md`, `routines/REGISTRY.md` | the committed prompt texts of the scheduled Routines and the table with the maintainer's step; `test/routines.test.mjs` |
| `.github/workflows/release-tag.yml` | tags `v<version>` and publishes the release when a bump merges to `main` |
| `docs/adr/` | the kit's own decision records and harvested design snapshots; maintainer reading; nothing reads or vendors them |
| `test/` | `npm test` (`node --test "test/**/*.test.mjs"`), zero dependencies |
