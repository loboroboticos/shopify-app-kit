# shopify-app-kit

A Claude Code plugin for developer sessions that build Shopify apps. It ships generic tooling only: guard hooks
that read a per-repo manifest, skills, review agents and workflows, the repo shell a new app starts from, and
the operating layer (a label set).
Nothing in this repo knows about any particular app, store or hosting account; every repo-specific fact lives
in the consumer's `.claude/shopify-app.json`.

The repo root is the plugin root and its own marketplace.

## What you get

| Component | What it does |
| --- | --- |
| `agents/prisma-migration-reviewer.md` | Diff-stage reviewer for `schema.prisma` and migrations, keyed to `database.*`, `paths.prisma` and `deploy.scaleToZeroBeforeMigrate`: destructive operations, schema/migration parity, hand-edited SQL, RLS on new tables, the scale-to-zero step, shared-beta drift, refresh-token columns for expiring offline tokens. Never proposes editing a generated migration in place. |
| `agents/storefront-extension-reviewer.md` | Diff-stage reviewer for theme app extensions, a one-line no-op when `paths.extensions` is empty: settings-schema compatibility, platform-minted block uids, edge-cache assumptions, asset size limits, vendored-copy parity with a drift test under `checks.tripwireDir`, no server round-trip on the render path, locales in step with the schema. |
| `hooks/kit-pr-check.yml` + `hooks/pr-check.mjs` | The required check: the commit status `shopify-app-kit/pr-check` fails a PR while its text, lane, review, hold or the maintainer's ui `yes` is wrong, each failure with its fix. Vendored by `sync` to `.github/workflows/` and `.github/kit/`; the rules are the script's header. |
| `hooks/preflight.mjs` | Probes what this surface (a session or CI) can actually run, from the manifest's `preflight` section, and prints each failure with its fix and owner. Vendored by `sync` to `.github/kit/`; runs at SessionStart, in CI and on demand. See [Preflight](#preflight). |
| `hooks/guard-shopify-cli.sh` | PreToolUse guard for `shopify app dev`, `shopify app deploy`, `shopify app config use`, `<pm> run deploy` and `shopify theme dev`, driven by the manifest's `shopifyCli` policies, read from this checkout only: a checkout that predates a stricter policy enforces the older one until its `.claude/shopify-app.json` is updated from `origin/<default>`; the preflight reports the difference at session start, the drift notice after the next guarded `git` or `gh` call. Fails closed when the manifest or `jq` is missing. |
| `hooks/guard-protected-branch.sh` | PreToolUse guard for `git push`, `gh pr merge`, `gh pr edit --base`, `gh api` writes and `gh workflow run`, and (under a second matcher, `mcp__.*github.*`) the GitHub MCP tools that push, merge, retarget a PR or run a workflow, on any repo, driven by `branches.protected` and `deploy.protectedWorkflows`. Lets the session open a promotion PR, never land one. Fails closed when the manifest, `jq`, a PR's base or a run's workflow cannot be read (an MCP merge or rerun needs `gh`). |
| `hooks/guard-package-manager.sh` | PreToolUse guard that keeps `pnpm` and `npm` in the directories `packageManagers` maps them to (exact entry; effective directory after `cd`, `pnpm -C`, `npm --prefix`). Fails closed when the manifest or `jq` is missing. |
| `hooks/guard-migrations.sh` | PreToolUse guard that keeps destructive Prisma commands out of a session: `prisma migrate reset` (under any prefix: `npx`, `pnpm exec`, `pnpm dlx`, `npm exec`, `yarn`, `bunx`, a path, bare), `prisma db push --force-reset` / `--accept-data-loss`, and `prisma db execute` whose command text carries `DROP DATABASE`, `DROP SCHEMA` or `TRUNCATE`. Everything else Prisma passes; `prisma migrate deploy` prints one reminder line when `deploy.scaleToZeroBeforeMigrate` is true. The block message names `database.provider`, `database.sharedDevDbWithBeta` and `paths.prisma`. Prose (a `cat` heredoc, an echo, a commit message) never blocks. Fails closed when the manifest or `jq` is missing, for the guarded forms only. |
| `hooks/lib.sh` | Shared bash the guards source: manifest resolution, block messages, path normalisation, and a command lexer (an awk program) that reads a command as bash and zsh would, quotes, substitutions, heredocs and `cd` included. Without `awk` every command a guard reads fails closed. |
| `/shopify-app-kit:sync` | Vendors the guards into the consumer and records the kit version in the manifest. |
| `/shopify-app-kit:new-app <app-name> [--server-dir <dir>] [--pm npm\|pnpm] [--default-branch <b>] [--protected-branch <b>] [--dry-run <dir>]` | Scaffolds a new app: `shopify app init` from the official React Router template (or a clone when init needs an account), the `templates/` shell applied by `skills/new-app/scripts/apply-overlay.mjs` with the placeholders substituted, the guards vendored, the manifest stamped, the expiring-token flag and session columns checked, the Prisma datasource pointed at Postgres, `docs/README.md` and the first ADR written; verified by the docs-consistency test, `scripts/validate-manifest.mjs` and `scripts/smoke-guards.sh`; one local commit and the maintainer's checklist (remote, registration, hosting, database roles, secrets). `references/carry-over.md` covers code from an earlier attempt. See [Scaffolding](#scaffolding). |
| `writing` (model-invocable) | How the maintainer's phone-read text is written: conclusion first, who it changes, exact numbers and UTC dates, what was not run, one question per comment with a default, platform facts with a quote, URL, date and `Reopen if:`, and every PR, issue or run named as a full link. Points to the templates for the shapes. |
| `dev-loop` (model-invocable) | Runs `shopify app dev` with the manifest's dev config and the bindings-file store, adds the sandbox port flag, ends every session with `app dev clean`, keeps theme work out of the app repo. `references/cli-traps.md` has the four CLI traps. |
| `/shopify-app-kit:release [beta\|extension\|server]` | Opens the promotion PR (never merges), releases extensions with the deploy config and verifies the slug, explains the server release by push, scales to zero before migrating, warns before live billing, ends with a checklist. References on billing posture, migrations, CI posture. |
| `tripwire` (model-invocable) | Writes one offline test that fails when two files disagree and names the repair. References: the patterns worth copying, checks vs probes. |
| `tenancy` (by name only) | Tenant isolation keyed to `database.rls`, `auth.expiringOfflineTokens` and `paths.prisma`: fail-closed RLS with two database roles, the isolation canary and probe registry run as the runtime role, server-side tenant bootstrap with lazy provisioning, principal and append-only audit identity, one per-shop-locked refresh chokepoint for expiring offline tokens, the verify-record-process-mark webhook seam. |
| `mcp-connector` (by name only) | Building the app's own operator-facing MCP server (a product feature, never part of the kit): per-grant tokens hashed at rest with tenant-prefixed routing under RLS, OAuth with dynamic client registration and PKCE, the redirect-URI policy with loopback bypass, a tool manifest with a build-time parity check, per-token rate limits and budgets on billed calls, operator skills shipped from the app. |
| `classify` (by name only) | Cheap, high-speed classification (Jev / TypeSafe) as a capability the app adopts: one transport reading `TYPESAFE_API_KEY`, a `classify` manifest section that registers every label set and a per-tenant budget, a calibrated confidence the caller thresholds on to auto-act or escalate, and the operator MCP classify tool as the first call. Text-only; deterministic signals stay rules. |
| `templates/` | The repo shell a new app starts from: CI with migrate rehearsal and drift check, secret scanning from a checksum-verified binary, a dependency audit that opens issues, dependabot with framework majors ignored, the work-item issue template with the executor ladder, `.env.example` with public/secret/local markers, the docs map and its consistency test, the ADR shape and seed decisions, `.claude/` wiring (settings pin, bootstrap hook, starter manifest, rule seeds, CLAUDE.md). See [Scaffolding](#scaffolding). |
| `labels.json` + `scripts/sync-labels.mjs` | The label set every consumer carries (eight work types, three priorities, five ROI buckets, gating and origin labels) with the `ladder` array, and the zero-dependency script that creates or updates them through `gh label create --force` (`--dry-run`, `--repo <owner>/<repo>`; never deletes). |
| `/kit-dev` (project skill in `.claude/skills/`, not shipped) | Maintainer guide for this repo. |
| `lessons/README.md` | How a lesson from the consumer apps enters the kit, its classes and the source labels. See [Lessons](#lessons). |
| `schemas/shopify-app.v1.schema.json` | The manifest contract (JSON Schema, draft 2020-12). |

## Adopting the kit in an app repo

1. Pin the plugin from the repo's `.claude/settings.json`:

   ```json
   {
     "extraKnownMarketplaces": {
       "shopify-app-kit": {
         "source": { "source": "github", "repo": "loboroboticos/shopify-app-kit" }
       }
     },
     "enabledPlugins": {
       "shopify-app-kit@shopify-app-kit": true
     }
   }
   ```

   The repository is public, so the pin resolves from any session or CI without a token. A project pin registers the
   marketplace but does not install the plugin until `claude plugin install` has run once, so a consumer that runs in
   cloud sessions adds a repo-owned SessionStart hook (see a consumer's `.claude/hooks/kit-bootstrap.sh`) that installs
   it when absent; the vendored guards fire either way.

2. Write `.claude/shopify-app.json` (see the manifest contract below; start from
   `test/fixtures/manifests/npm-root-app.json` or `pnpm-root-app.json`).

3. Run `/shopify-app-kit:sync`. It copies `hooks/lib.sh` and `hooks/guard-*.sh` into `.claude/hooks/kit/` (the gate
   and preflight into `.github/`), sets `kit.version` in the manifest, and prints the settings snippet (one entry
   per guard plus preflight under SessionStart; `skills/sync/SKILL.md`, step 5). Guards are vendored on purpose: they
   fire from the consumer's own settings even when the plugin has not loaded (fresh clone, offline marketplace).
   The plugin's `hooks/hooks.json` registers `preflight.mjs --parent-only`.

4. Commit `.claude/shopify-app.json`, `.claude/hooks/kit/` and `.claude/settings.json`. Open a new session; the
   preflight line should report no failure.

## Scaffolding

A new app starts from the official template and then applies the kit's repo shell:

```bash
shopify app init --template=https://github.com/Shopify/shopify-app-template-react-router
```

`templates/` holds everything the template does not give you (the `templates/` row above);
`templates/README.md` lists every file, every placeholder and the gitleaks pin, and `test/templates.test.mjs`
keeps the directory honest.

`/shopify-app-kit:new-app <app-name>` does the whole thing: the preconditions, `shopify app init` (or a clone
when init would need the maintainer's account), the overlay through `skills/new-app/scripts/apply-overlay.mjs`,
the edits a public app needs, verification, one local commit, and the maintainer's checklist for everything it
never creates (the GitHub repository, the registration, the hosting app, the database, secrets). `--dry-run <dir>`
stops before the commit. The steps and the merge rules are the skill's own (`skills/new-app/SKILL.md` and its
references); this README does not repeat them.

Upgrading: bump nothing in the consumer, just re-run `/shopify-app-kit:sync` after the kit tags a new version.
The `kit-version` preflight probe flags hook headers whose `# shopify-app-kit vX.Y.Z` line no longer matches `kit.version`. Point the
manifest's optional `$schema` at the newest tag
(`https://raw.githubusercontent.com/loboroboticos/shopify-app-kit/v<version>/schemas/shopify-app.v1.schema.json`).

## Companion plugins

The kit has two companions and never overlaps them. Shopify's official `shopify-ai-toolkit` plugin answers what
the platform does (Admin API docs and schema search, the CLI reference, the pre-submission compliance check);
the kit answers what this repo's manifest requires, and a kit skill calls the companion for platform facts and
says "unverified" without it.

```bash
claude plugin install shopify-ai-toolkit@claude-plugins-official
```

In a consumer scaffolded from `templates/`, `.claude/hooks/kit-bootstrap.sh` installs the kit release `kit.version` names and the Shopify companion in a remote session
and writes the Shopify companion's telemetry opt-out.

## The manifest contract

`.claude/shopify-app.json`, schema v1. The top level is closed (`additionalProperties: false`); sections grow
additively. Required sections: `kit`, `app`, `shopifyCli`, `branches`, `packageManagers`. Two optional metadata keys
are also allowed at the top level: `$schema` (a URL to this schema, for editors) and `$comment` (a free-text note);
the hooks ignore both.

```json
{
  "kit": { "schemaVersion": 1, "version": "0.1.0" },
  "app": { "name": "Example App", "kind": "embedded-app", "handles": { "prod": "example-app", "dev": "example-app-dev-1" } },
  "shopifyCli": {
    "configs": { "dev": "example-dev", "deploy": "example" },
    "requireConfigFlag": true,
    "devPolicy": "config-required",
    "deployPolicy": "config-required",
    "configUsePolicy": "allowed",
    "themeDevFromRoot": "block"
  },
  "branches": { "default": "beta", "protected": ["main"], "promotion": { "from": "beta", "to": "main" } },
  "packageManagers": { ".": "npm", "web": "pnpm" },
  "paths": { "server": "web", "shopifyServer": "web/app/shopify.server.ts", "appTomls": ["shopify.app.example.toml"] },
  "apiVersion": { "expected": "2026-07", "pins": ["web/app/shopify.server.ts"] },
  "webhooks": { "topics": ["app/uninstalled", "app/scopes_update"], "compliance": true },
  "scopes": { "required": ["read_products"], "optional": [] },
  "deploy": { "targets": { "prod": { "fly": "example-app", "flyToml": "web/fly.toml", "workflow": "deploy.yml" } }, "protectedWorkflows": ["deploy.yml"] },
  "billing": { "live": true, "testFlag": "BILLING_TEST", "method": "app-pricing" },
  "auth": { "expiringOfflineTokens": true },
  "database": { "provider": "prisma-postgres", "rls": false },
  "docs": { "adrDir": "docs/adr", "mapFile": "README.md", "mapHeading": "## Docs map" },
  "checks": { "tripwireDir": "test/claude" }
}
```

Keys the hooks read:

| Key | Values | Effect |
| --- | --- | --- |
| `kit.schemaVersion` | `1` | Guards refuse to run (fail closed) unless this is `1`. |
| `kit.version` | string or `null` | Set by `sync`; compared with the vendored hooks' headers. |
| `shopifyCli.devPolicy` | `config-required` / `operator-only` / `allowed` | `shopify app dev [clean]` must carry `--config <configs.dev>` / is blocked outright / passes. |
| `shopifyCli.deployPolicy` | same enum | `shopify app deploy` must carry `--config <configs.deploy>` / is blocked outright / passes. `npm|pnpm|yarn|bun run deploy` (and `pnpm deploy`) is blocked unless `allowed`. |
| `shopifyCli.configUsePolicy` | same enum | `shopify app config use X`: X must be a manifest config / blocked outright / passes. |
| `shopifyCli.configs.{dev,deploy}` | config names | Required when the matching policy is `config-required`. A `--config` value that differs from the manifest is blocked: a wrong config is worse than a missing one. |
| `shopifyCli.themeDevFromRoot` | `block` / `allow` | `shopify theme dev` whose effective directory (after `cd` / `--path`) is the repo root is blocked. A `cd` to a non-literal path before it fails closed. |
| `branches.protected` | non-empty array | `git push` to one of these (explicit refspec, `--all`/`--mirror`, or an implicit/`HEAD` push from a checkout on one), `gh pr merge` into one, `gh pr edit --base` onto one, and `gh api` writes to `pulls/<n>/merge`, `/merges`, `git/refs/heads/<branch>` or a `mergePullRequest` mutation are blocked. An empty array fails closed. |
| `branches.default`, `branches.promotion` | branch name; `{ from, to }` or `null` | Only quoted in the block message: "Target `<default>` instead; Claude may open a `<from> -> <to>` promotion PR when asked, never merge it." `gh pr create --base <protected>` is allowed for exactly that. |
| `deploy.protectedWorkflows` | workflow file names | `gh workflow run` of one of these is blocked, matched by file name, by `.github/workflows/<file>`, or by the workflow's `name:` read from the consumer's `.github/workflows/<file>`. |
| `packageManagers` | `{ "<dir>": "npm" \| "pnpm" }` | `pnpm …` in a directory mapped to `npm`, and `npm install\|ci\|i\|add\|update\|uninstall\|run …` in a directory mapped to `pnpm`, are blocked. The directory is the effective one after `cd`/`pushd`/`popd`, `pnpm -C`/`--dir` or `npm --prefix`, looked up as an exact repo-relative entry (`"."` = root); unmapped directories are left alone (no nearest-ancestor lookup yet). A `cd` to a non-literal path before a guarded command fails closed. |
| `deploy.scaleToZeroBeforeMigrate` | boolean | `guard-migrations`: an allowed `prisma migrate deploy` prints one reminder line (scale the app to zero before migrating, per the `release` skill's `migrations-and-zero-downtime.md`) when this is `true`; nothing is blocked on it. `release-readiness` notes it under the migrations dimension. |
| `paths.prisma`, `database.provider`, `database.sharedDevDbWithBeta` | repo-relative path; string; boolean | `guard-migrations` blocks `prisma migrate reset`, `prisma db push --force-reset` / `--accept-data-loss` and a `prisma db execute` carrying `DROP DATABASE`, `DROP SCHEMA` or `TRUNCATE` whatever these say; the block message quotes them so the session knows which database the checkout reaches. `release-readiness` runs its migrations dimension only when the range touches `paths.prisma`. |

Keys the skills and review agents read (no guard behaviour):

| Key | Values | Read by |
| --- | --- | --- |
| `auth.expiringOfflineTokens` | boolean | The app runs `future.expiringOfflineAccessTokens` and its session table carries `refreshToken` and `refreshTokenExpires`. Which apps must and from when, and how pre-flag installs migrate: `tenancy`'s `expiring-tokens.md` ("Migrating existing installs"). `tenancy` and `prisma-migration-reviewer` check the flag and the columns. |
| `billing.method` | `billing-api` / `app-pricing` / `none` | App Pricing (the successor of Managed Pricing) is the default for public apps and public-apps-only, delivers no subscription webhooks (status comes from the Partner Active Subscription API); the Billing API is legacy but functional and public-apps-only too; a custom-distribution app cannot bill through Shopify. `release` and the billing rule seed read it. |
| `docs.adrDir`, `docs.mapFile`, `docs.mapHeading` | repo-relative paths and a heading | Where the ADR series and the docs map live; the templates' `docs-consistency` test reads them. |
| `classify.provider`, `classify.labelSets`, `classify.budget`, `classify.defaultEscalateThreshold` | `jev`; a label-set registry; a per-tenant `monthlyCap`; a 0..1 floor | How the app calls a classifier: the `classify` skill reads the section. Absent means the app classifies nothing. |
| `review.guarded`, `review.guardedExcept`, `review.ui`, `review.uiExcept`, `review.approvers`, `review.models` | globs (`guardedExcept`: files under `guarded` that do not raise pr-check's guarded floor; `uiExcept` the same for `ui` and its ui floor); logins (`approvers`: whose `yes` on a lane:ui issue or PR counts as the maintainer's, for the ui rule only); globs; `{ "default", "mechanical", "<agent>": model }` | `guarded` and `ui` set pr-check's floors and the review's lane. `models` is what the review workflow passes to the agents it launches (`args.models`); unset, the workflow's own defaults apply. |
| `kit.portfolioId`, `kit.routines` | an opaque id; routine file names (deprecated in 0.24.0: the routine prompts are gone, so it is ignored) | Validated against the schema. |

`operator-only` blocks tell the session to ask the maintainer to run the command from their terminal.
Block messages start with `Blocked by shopify-app-kit/<hook>:` and end with
`Cases: shopify-app-kit test/hooks.test.mjs (vX.Y.Z).` so a consumer can trace any block to a test case.

Manifest lookup order: `$SHOPIFY_APP_KIT_MANIFEST`, then `$CLAUDE_PROJECT_DIR/.claude/shopify-app.json`, then the
nearest `.claude/shopify-app.json` walking up from the command's working directory. The consumer root is the
manifest's grandparent (or `$SHOPIFY_APP_KIT_ROOT` / `$CLAUDE_PROJECT_DIR` when the manifest lives elsewhere).

## Reviewing a PR

`workflows/review.js` reviews a PR with only what its lane needs and returns one comment for the caller to post, first
line the `pr-check` marker at the head (`skills/lane/references/lanes.md` has the caller's side). Trivial runs nothing;
standard one plain-prompt review carrying the issue's acceptance criteria; complex and ui add `qa` and the specialists
the changed paths call for (`security-reviewer`, `ux-reviewer` on screenshots, `prisma-migration-reviewer`,
`storefront-extension-reviewer`); guarded adds an independent pass. A finding counts only with a rule and evidence; one
fix round and one verify pass, then "stop: escalate". Every `agent()` call names its model; `review.models` in the
manifest overrides them. The workflow posts nothing and writes no review.

`hooks/pr-check.mjs` is the one required check: it fails a PR while its text, lane, review, hold or the maintainer's ui
`yes` is wrong, each failure with its fix.

## Preflight

`hooks/preflight.mjs` probes what a session or CI can run before a task meets a blocker halfway. `preflight.capabilities`
maps a name to one probe: `tool` (`bin`, `min`), `env` (`names`; values never printed), `file` (`path`), `plugin`
(`name`), `guards`, `host` (`url`, `expect`; curl), `command` (`run`, `cwd`, `timeout`), plus `tier` (`fast`, or `full`
for `--full`), `required`, `surfaces` (`session`, `ci`), a one-line `fix` and its `owner` (`agent`, `human`);
`preflight.lanes` groups them, and `--can <lane>` answers by exit code. In CI it is one step in the existing workflow:
`run: node .github/kit/preflight.mjs --full`. Flags and exit codes: the script's header; each key: the schema.

## Lessons

What the consumer apps taught the kit lives as text in the skill reference files and review agents that own it,
each with its class (`rule`, `recipe`, `lens` or `adr-seed`) and a `Sources:` line naming a product's
`kit.portfolioId` or a founding `app-N` label from the Sources table in `lessons/README.md`. There is no separate
catalogue: a lesson lives while a skill or agent sends a session to its home. `lessons/README.md` has the
extraction discipline and the lesson-proposal door.

## The operating layer

GitHub issues are the only work queue, for agents and humans alike; nothing writes to a project board. Every
issue carries exactly one **work-type label** from the executor ladder, one priority and one ROI bucket, and its
body says what closing it needs.

- **`labels.json`** is the label set: `code only` (a PR closes it), the agent rungs `agent:ci` (an Actions
  workflow with the repo's existing secrets), `agent:cloud` (reaches the store, no login) and `agent:local` (the
  maintainer's logged-in machine), the human rungs `human:bootstrap` (a one-time maintainer action whose Unlocks
  become agent work), `human:decision` (answered by a `decision:` comment), `human:account` and `human:legal`;
  `p1`/`p2`/`p3`; `roi:5`…`roi:1`; `lane:trivial`, `lane:standard`, `lane:complex`, `lane:ui`, `lane:guarded`; `launch-gate`, `blocked`, `hold`, `live-run-owed`, `deploy`; `relayed-by-agent`, `platform`, `qa`, `dependencies`, `bug`,
  `documentation`. Its `ladder` array is the executor order. `node scripts/sync-labels.mjs [--repo <owner>/<repo>]
  [--dry-run]` creates or updates them with `gh label create --force` and never deletes one.
- **The portfolio is discovered, never listed.** Each consumer's manifest declares `kit.portfolioId` (an opaque
  id, never a name); a session reads the repositories attached to it and keeps the ones carrying the id. Nothing private is written anywhere in the kit.

`test/labels.test.mjs` keeps the set in shape.

## The three-plugin rule

Each app has up to three plugins, and they never mix:

1. **This kit** (developer-facing): guard hooks, skills, review agents used by sessions that write the app's code.
   Generic, versioned, shared across apps.
2. **The app's operator plugin** (a separate repo per app): what the app's operator runs day to day. It may embed
   store-specific facts; the kit must not.
3. **The app repo's own `.claude/`**: the manifest, the vendored guards, repo-local skills and tripwires.

A test (`test/no-repo-literals.test.mjs`) fails the kit's CI on store handles, client ids, hosting app names or
business names, so operator or repo facts cannot leak into the kit.

## Developing the kit

```bash
node --test "test/**/*.test.mjs"     # or: npm test
claude plugin validate . --strict
claude plugin validate .claude-plugin/plugin.json --strict
claude plugin validate skills --strict
claude --plugin-dir .                # /shopify-app-kit:sync should be listed
```

See `/kit-dev` (.claude/skills/kit-dev/SKILL.md) for how to add hooks, skills, agents and workflows, and
how to release. Any change under `skills/`, `agents/`, `hooks/`, `workflows/`, `schemas/`, `lessons/`
or `.claude-plugin/` needs a version bump; CI checks it on PRs to `main`.

Releases are tagged on merge: `.github/workflows/release-tag.yml` runs on every push to `main`, reads the version
from `.claude-plugin/plugin.json`, creates the annotated tag `v<version>` if it does not exist, and publishes a
GitHub Release whose notes are that version's `CHANGELOG.md` section. Never push a kit tag by hand.

## License

MIT (see `LICENSE`). The two review agents removed in 0.24.0 were adapted from Cursor's Thermos plugin, also MIT; its notice stays in
the third-party section of `LICENSE` for the earlier releases.
