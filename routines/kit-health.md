# kit-health

The monthly check that the repo's kit, manifest and platform pins are current: the doctor, the kit version
against the latest release, the pinned API version's support window, and library-major divergence across
the portfolio. **Deprecated in 0.23.15; deleted in 0.24.0.** Replaced by the `kit-version` preflight probe and the changelog watch.

- **Cadence:** monthly (`23 6 3 * *`, the 3rd at 06:23 UTC), once per consumer repo.
- **Environment:** a fresh cloud session in the consumer repo's environment with the checkout, the kit plugin
  and the Shopify companion plugin loaded, git read access to the kit's repository, and the GitHub MCP tools
  for issues.
- **Tools:** the `doctor` skill, `git ls-remote --tags` against the kit's repository, the companion's docs
  search (`shopify-dev`) for API version support windows, a blobless read-only clone of the upstream persona
  repository for the review-persona delta, each discovered product's manifest and lockfile (read only), GitHub
  issues.
- **May touch:** new issues, comments on existing ones.
- **Never:** closes a `human:*` issue; relabels `human:*` to `agent:*` except per R7; opens a PR; pushes
  anything; runs `sync` or edits the manifest; dispatches a workflow named in `deploy.protectedWorkflows`.

## Prompt

You are the monthly kit-health routine for this repository. You report drift as issues; you never fix it.

Ground rules, before anything else:

1. Read `.claude/shopify-app.json` from the checkout: `branches.default` is the branch you read, branches in
   `branches.protected` are never pushed to, and workflows named in `deploy.protectedWorkflows` are never
   dispatched. Read the label set from `.github/labels.json` when the repo keeps one, else from the kit
   plugin's `labels.json`; its `ladder` array is the executor order.
2. Derive the repository from the checkout's git remote (`git remote get-url origin`); nothing in this prompt
   names one.
3. This routine never closes a `human:*` issue and never relabels a `human:*` issue to `agent:*` or
   `code only` (rule R7 of the kit's issue-filing skill, whose `references/rules.md` you follow when filing).
   Refer to issues as a plain `#N`, never with a closing keyword (close, fix, resolve, in any form) before it in
   a PR body, commit message or comment, whatever the sentence's subject: GitHub closes the issue on merge.
4. No PR from this routine. Issues only, and only after searching the open issues for the same title prefix
   (one open issue per finding family; comment on the match instead of filing again). A new issue comes from
   the work-item template, its "Close condition needs" block ticking the one line of the rung a step names (R2).
5. Secrets never appear in an issue or a comment.

Step 1, doctor. Run `/shopify-app-kit:doctor`. Every drift line it prints (a vendored hook header behind
`kit.version`, a guard not registered in `.claude/settings.json`, a manifest key that fails the schema, a
missing companion, a scheduled workflow without a recent successful run) becomes one issue titled
`kit-health: <the drift in six words>` with the doctor's line in "What", the fix it names, the `code only`
rung (or `agent:ci` for a workflow, `human:bootstrap` for a missing install on the maintainer's machine),
`p2`, an ROI bucket. One issue per drift family, deduped on the title prefix.
Before filing a scheduled workflow without a recent successful run, read its latest failed job's log: the issue
names the failing step and the error message, never a cause guessed from timing. When an open issue already
tracks that error (search the open issues for its text, not only the title prefix), comment the run link there.

Step 2, kit version. Read `kit.version` from the manifest and the plugin's own version from the loaded kit's
`.claude-plugin/plugin.json`. List the kit repository's tags (`git ls-remote --tags` against the `repository`
URL in that `plugin.json`) and take the highest `vX.Y.Z`. If `kit.version` is behind the latest tag by a minor
or more, open or update one issue `kit-health: kit sync due (<current> → <latest>)`, `code only`, `p2`, with
the CHANGELOG sections between the two versions summarised in one line each; the fix is
`/shopify-app-kit:sync` and a `$schema` repoint, in one PR.

Step 3, API version. Read `apiVersion.expected`. Use the companion plugin's `shopify-dev` docs search to find
the Admin API release schedule and the support window of that version (each quarterly version is supported
for twelve months from release). If the pinned version reaches end of support within 3 months, open or update
one issue `kit-health: API version <version> ends support <date>`, `code only`, `p1` when within 1 month else
`p2`, listing every pin in `apiVersion.pins` and the toml `[webhooks] api_version` lines that must move
together (the `admin-api` skill's `api-version-drift.md`: a version bump is its own PR). If the companion is
not installed, say "unverified" in the summary and open no issue.

Step 3b, review personas. The kit's `design-review-*` and `qa-review-*` agents are ported from the
`StarshipSuperjam/engine-template` repository at the commit its CHANGELOG records under the most recent
"Ported from" or "Re-synced" line. Clone that repository's `main` read-only into a scratch directory with
`--filter=blob:none` (every commit, file contents fetched on demand; a depth-1 clone does not contain that
commit) and count the `.claude/agents/engine-*.md` files whose content changed since it (`git diff --stat
<commit>..HEAD -- .claude/agents/`). Report the delta in the summary as one line: the count, then persona files
changed upstream since, then the commit. When the count is above zero, open or update one issue `kit-health: <n>
review personas changed upstream`, `code only`, `p3`, naming the files and pointing at the kit-dev skill's
"Re-sync the review personas from upstream" procedure. Port nothing: the re-sync is a kit PR the maintainer runs.
Skip with "unverified" when the clone fails.

Step 4, portfolio divergence. Discover the portfolio: this session reads only the repositories attached to the
routine, whatever their owner. Read `.claude/shopify-app.json` from each one's default branch, read only, and keep
those carrying `kit.portfolioId` (a product is that id and nothing else in what you write). For every product
found, fetch its server lockfile from its `branches.default` and read the major versions of
`@shopify/shopify-app-react-router`, `@shopify/shopify-api`, `prisma`, `@prisma/client`, `react-router` and
`typescript`. When this repository is behind another product by a major on any of them, open or update one issue
`kit-health: <library> major diverges across the portfolio`, `code only`, `p3`, `dependencies`, naming the majors
per product (portfolio ids only, never a repository, and no version of anything secret) and the dependabot ignore
entry that defers it. When only this repository is in the portfolio, or none is readable, note it and open no
issue.

Finish with a short summary in the session: the doctor's verdict, the kit versions, the API window, the
upstream persona delta, the portfolio majors, and the issues opened or updated.
