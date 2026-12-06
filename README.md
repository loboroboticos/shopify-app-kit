# shopify-app-kit

A Claude Code plugin for developer sessions that build Shopify apps. It ships generic tooling only: guard hooks
that read a per-repo manifest, skills, review agents and workflows, the repo shell a new app starts from, and
the operating layer (a label set, the issue-filing rules, the scheduled routines' prompt texts).
Nothing in this repo knows about any particular app, store or hosting account; every repo-specific fact lives
in the consumer's `.claude/shopify-app.json`.

The repo root is the plugin root and its own marketplace.

## What you get

| Component | What it does |
| --- | --- |
| `/shopify-app-kit:review` | Deep pre-merge review: the two agents below run in parallel on the branch diff, each checking it against the manifest, and the skill synthesizes one verdict. |
| `agents/review-correctness.md` | Bugs, breakage, security and devex, plus every manifest contract: auth boundaries, API version pins, webhook coverage and compliance, scopes, CLI configs, protected workflows, billing test flag, shop-scoped queries and migrations. |
| `agents/review-quality.md` | Harsh maintainability review against the app's canonical layers (Shopify server module, thin routes, one GraphQL home, per-topic webhooks, shop-scoped data layer), file-size limit from `checks.fileSize`, spaghetti growth, code-judo simplifications. |
| `agents/classifier-reviewer.md` | Classification review keyed to the manifest's `classify` section: every classify call names a declared label set, is billed against a per-tenant budget, auto-acts only at or above its confidence threshold, passes no image to the text-only provider, and leaves deterministic signals as rules. Read-only; the `review` skill launches it when `classify` is declared. |
| `agents/design-review-architecture.md` | Plan-stage reviewer: boundaries, data model, seams, build order, and prose rules that should be checks. Read-only; reports findings, the operator decides. |
| `agents/design-review-feasibility.md` | Plan-stage reviewer: can it be built, shipped and run, given the manifest's deploy, database and billing posture. |
| `agents/design-review-product-intent.md` | Plan-stage reviewer: reads the raw request separately from the plan; is this the right thing, is the scope right, are the success criteria checkable. |
| `agents/design-review-risk-governance.md` | Plan-stage reviewer: how the plan could fail, be abused or cross a rule (trust boundaries, scopes, privacy, compliance, protected paths to production). |
| `agents/qa-review-security-governance.md` | Diff-stage reviewer: is the built change safe to release (authenticators, shop scoping, untrusted input, secrets, compliance, change control). |
| `agents/qa-review-spec-conformance.md` | Diff-stage reviewer: requirement by requirement, met / divergent / untested; a partial or deferred build is a divergence. |
| `agents/qa-review-technical-integrity.md` | Diff-stage reviewer: internal health (layers, performance, observability, reliability, tests, dead code, comments that describe the code). |
| `agents/qa-review-usability.md` | Diff-stage reviewer: does it work well for the merchant, the shopper and the operator (friction, accessibility, error recovery, learnability). |
| `agents/qa-review-divergence-hunter.md` | Diff-stage reviewer that assumes a divergence exists and hunts for it: green tests that check the wrong thing, guardrails that can be slipped past, half-done requirements, code nobody asked for. |
| `agents/prisma-migration-reviewer.md` | Diff-stage reviewer for `schema.prisma` and migrations, keyed to `database.*`, `paths.prisma` and `deploy.scaleToZeroBeforeMigrate`: destructive operations, schema/migration parity, hand-edited SQL, RLS on new tables, the scale-to-zero step, shared-beta drift, refresh-token columns for expiring offline tokens. Never proposes editing a generated migration in place. |
| `agents/storefront-extension-reviewer.md` | Diff-stage reviewer for theme app extensions, a one-line no-op when `paths.extensions` is empty: settings-schema compatibility, platform-minted block uids, edge-cache assumptions, asset size limits, vendored-copy parity with a drift test under `checks.tripwireDir`, no server round-trip on the render path, locales in step with the schema. |
| `/shopify-app-kit:pre-pr-review` | Workflow (`workflows/pre-pr-review.js`): scopes the branch from the manifest, runs the diff-stage roster in parallel (the stack reviewers only when the diff touches their files), merges findings on the same spot, sends every blocker and major to a skeptic, and returns one verdict (`block`, `changes-needed`, `approve`) with the merged findings and the review receipt for the PR body. Takes an optional base branch or `{ base, pr, reviewers, all, models, independent, independentFiles, delta, reviewerSession }`. |
| `/shopify-app-kit:independent-review <PR>` | The outsider review the gate requires on `review.independentFor` paths: pre-pr-review in independent mode (intent from the linked issue and the house rules only, the full roster plus `review-correctness`, an efficiency pass, an adversarial pass on the risky files), one COMMENT review carrying its receipt, and the link recorded in the PR body's receipt. Model-invocable, so an orchestrator can start it in a fresh session; it refuses in a session that authored the head commits or was handed the author's plan or notes. |
| `hooks/kit-pr-check.yml` + `hooks/pr-check.mjs` | The required check: the commit status `shopify-app-kit/pr-check` fails a PR while its text, lane, review, hold or the maintainer's typed `ok` is wrong, each failure with its fix. Vendored by `sync` to `.github/workflows/` and `.github/kit/`; the rules are the script's header. |
| `hooks/kit-review-gate.yml` + `hooks/review-gate.mjs` | Deprecated in 0.23.3 (deleted in 0.24.0); pr-check replaces it. The review gate, vendored by `sync` to `.github/workflows/` and `.github/kit/`. See [The review gate](#the-review-gate). |
| `hooks/preflight.mjs` | Probes what this surface (a session or CI) can actually run, from the manifest's `preflight` section, and prints each failure with its fix and owner. Vendored by `sync` to `.github/kit/`; runs at SessionStart, in CI and on demand. See [Preflight](#preflight). |
| `/shopify-app-kit:release-readiness` | Workflow (`workflows/release-readiness.js`): scopes the promotion range (`branches.promotion.from` -> `.to`, or `{ base, head }`), runs only the release dimensions the manifest enables (`api-version`, `webhooks`, `migrations` when the range touches `paths.prisma`, `branch-model`, `billing` when `billing.live`, `extension` when `paths.extensions` is set, `app-store-review` for a public app, its auth and scope checks over the whole checkout), each as one read-only kit agent on the shared finding shape, verifies every blocker and major, and returns `go`, `go-with-notes` or `no-go` with the findings and a pasteable checklist for the promotion PR body (the `release` skill's list, pre-ticked where a dimension passed). A dimension that returns nothing keeps the verdict off `go`. |
| `/shopify-app-kit:plan-review` | Workflow (`workflows/plan-review.js`): runs the four `design-review-*` agents in parallel on a plan (a markdown file path, a PR number whose body is the plan, or `#<issue>`), with the manifest facts the plan touches and the ADR directory in their prompts; merges findings on the same section, verifies every blocker and major, and returns `sound`, `revise` or `rethink` with the findings and the decisions the plan should record as ADRs (findings a reviewer tags `adr: true`). |
| `hooks/guard-shopify-cli.sh` | PreToolUse guard for `shopify app dev`, `shopify app deploy`, `shopify app config use`, `<pm> run deploy` and `shopify theme dev`, driven by the manifest's `shopifyCli` policies, read from this checkout only: a checkout that predates a stricter policy enforces the older one until its `.claude/shopify-app.json` is updated from `origin/<default>`; the doctor reports the difference at session start, the drift notice after the next guarded `git` or `gh` call. Fails closed when the manifest or `jq` is missing. |
| `hooks/guard-protected-branch.sh` | PreToolUse guard for `git push`, `gh pr merge`, `gh pr edit --base`, `gh api` writes and `gh workflow run`, and (under a second matcher, `mcp__.*github.*`) the GitHub MCP tools that push, merge, retarget a PR or run a workflow, on any repo, driven by `branches.protected` and `deploy.protectedWorkflows`. Lets the session open a promotion PR, never land one. Fails closed when the manifest, `jq`, a PR's base or a run's workflow cannot be read (an MCP merge or rerun needs `gh`). |
| `hooks/guard-package-manager.sh` | PreToolUse guard that keeps `pnpm` and `npm` in the directories `packageManagers` maps them to (exact entry; effective directory after `cd`, `pnpm -C`, `npm --prefix`). Fails closed when the manifest or `jq` is missing. |
| `hooks/guard-migrations.sh` | PreToolUse guard that keeps destructive Prisma commands out of a session: `prisma migrate reset` (under any prefix: `npx`, `pnpm exec`, `pnpm dlx`, `npm exec`, `yarn`, `bunx`, a path, bare), `prisma db push --force-reset` / `--accept-data-loss`, and `prisma db execute` whose command text carries `DROP DATABASE`, `DROP SCHEMA` or `TRUNCATE`. Everything else Prisma passes; `prisma migrate deploy` prints one reminder line when `deploy.scaleToZeroBeforeMigrate` is true. The block message names `database.provider`, `database.sharedDevDbWithBeta` and `paths.prisma`. Prose (a `cat` heredoc, an echo, a commit message) never blocks. Fails closed when the manifest or `jq` is missing, for the guarded forms only. |
| `hooks/lib.sh` | Shared bash the guards source: manifest resolution, block messages, path normalisation, and a command lexer (an awk program) that reads a command as bash and zsh would, quotes, substitutions, heredocs and `cd` included. Without `awk` every command a guard reads fails closed. |
| `hooks/doctor.sh` | SessionStart briefing: validates the manifest structurally, prints the app facts, reports vendored-hook drift, warns when `awk` is missing, checks the companion (one warning with the install command when `claude plugin list` does not list `shopify-ai-toolkit`, one info line while its telemetry opt-out file is absent, silent without the `claude` binary, never blocks), and, when `gh` is on PATH, prints one `Schedule:` line per scheduled workflow with the age of its last successful run (a warning past twice the cadence read from its cron; silent without `gh`). Silent in repos without a manifest. |
| `/shopify-app-kit:doctor` | Same checks, on demand, plus settings-registration drift; `references/companion.md` has the split between the two companions and the kit. |
| `/shopify-app-kit:sync` | Vendors the guards into the consumer and records the kit version in the manifest. |
| `/shopify-app-kit:new-app <app-name> [--server-dir <dir>] [--pm npm\|pnpm] [--default-branch <b>] [--protected-branch <b>] [--dry-run <dir>]` | Scaffolds a new app: `shopify app init` from the official React Router template (or a clone when init needs an account), the `templates/` shell applied by `skills/new-app/scripts/apply-overlay.mjs` with the placeholders substituted, the guards vendored, the manifest stamped, the expiring-token flag and session columns checked, the Prisma datasource pointed at Postgres, `docs/README.md` and the first ADR written; verified by the docs-consistency test, `scripts/validate-manifest.mjs` and `scripts/smoke-guards.sh`; one local commit and the maintainer's checklist (remote, registration, hosting, database roles, secrets). `references/carry-over.md` covers code from an earlier attempt. See [Scaffolding](#scaffolding). |
| `writing` (model-invocable) | How the maintainer's phone-read text is written: conclusion first, who it changes, exact numbers and UTC dates, what was not run, one question per comment with a default, platform facts with a quote, URL, date and `Reopen if:`, and every PR, issue or run named as a full link. Points to the templates for the shapes. |
| `dev-loop` (model-invocable) | Runs `shopify app dev` with the manifest's dev config and the bindings-file store, adds the sandbox port flag, ends every session with `app dev clean`, keeps theme work out of the app repo. `references/cli-traps.md` has the four CLI traps. |
| `admin-api` (deprecated in 0.23.4, deleted in 0.24.0) | Guards GraphQL, webhook and toml changes: pin discipline, topic/handler parity, the companion's `shopify-dev` skill for schema verification when installed (unverified otherwise), throw on `userErrors`. References on version drift, webhooks, GraphQL errors on 200, metaobjects and `$app:`, one-way distribution. |
| `/shopify-app-kit:release [beta\|extension\|server]` | Opens the promotion PR (never merges), releases extensions with the deploy config and verifies the slug, explains the server release by push, scales to zero before migrating, warns before live billing, ends with a checklist. References on billing posture, migrations, CI posture. |
| `tripwire` (model-invocable) | Writes one offline test that fails when two files disagree and names the repair. References: the patterns worth copying, checks vs probes. |
| `docs-owner` (deprecated in 0.23.4, deleted in 0.24.0) | Puts a fact in the one document that owns it, keeps reference docs undated, replaces warnings with checks, keeps CLAUDE.md under 200 lines with mechanics in path-scoped rules, shapes ADRs. |
| `tenancy` (by name only) | Tenant isolation keyed to `database.rls`, `auth.expiringOfflineTokens` and `paths.prisma`: fail-closed RLS with two database roles, the isolation canary and probe registry run as the runtime role, server-side tenant bootstrap with lazy provisioning, principal and append-only audit identity, one per-shop-locked refresh chokepoint for expiring offline tokens, the verify-record-process-mark webhook seam. |
| `mcp-connector` (by name only) | Building the app's own operator-facing MCP server (a product feature, never part of the kit): per-grant tokens hashed at rest with tenant-prefixed routing under RLS, OAuth with dynamic client registration and PKCE, the redirect-URI policy with loopback bypass, a tool manifest with a build-time parity check, per-token rate limits and budgets on billed calls, operator skills shipped from the app. |
| `classify` (by name only) | Cheap, high-speed classification (Jev / TypeSafe) as a capability the app adopts: one transport reading `TYPESAFE_API_KEY`, a `classify` manifest section that registers every label set and a per-tenant budget, a calibrated confidence the caller thresholds on to auto-act or escalate, and the operator MCP classify tool as the first call. Text-only; deterministic signals stay rules. |
| `templates/` | The repo shell a new app starts from: CI with migrate rehearsal and drift check, secret scanning from a checksum-verified binary, a dependency audit that opens issues, dependabot with framework majors ignored, the work-item issue template with the executor ladder, `.env.example` with public/secret/local markers, the docs map and its consistency test, the ADR shape and seed decisions, `.claude/` wiring (settings pin, bootstrap hook, starter manifest, rule seeds, CLAUDE.md). See [Scaffolding](#scaffolding). |
| `issue-filing` (deprecated in 0.23.4, deleted in 0.24.0) | Files, triages or relabels a GitHub issue on the operating model: the label set from `labels.json`, one work-type label from the executor ladder, one priority, one ROI bucket, the "Close condition needs" block, bootstraps that name where a value goes and what they unlock, decisions with options, irreversible work routed to a human, CI-filed issues deduped on the title prefix. `references/rules.md` (the ten rules and the queue exemption) and `references/executor-ladder.md` (each rung, readiness, substitution). See [The operating layer](#the-operating-layer). |
| `labels.json` + `scripts/sync-labels.mjs` | The label set every consumer carries (eight work types, three priorities, five ROI buckets, gating and origin labels) with the `ladder` array, and the zero-dependency script that creates or updates them through `gh label create --force` (`--dry-run`, `--repo <owner>/<repo>`; never deletes). |
| `routines/` | The committed prompt texts of the scheduled Routines (`triage`, `nuclear-review`, `pr-steward`, `kit-health`, `graphify-refresh`, `dependency-wave`, `dev-parity`, `kit-tidy`), each with its cadence, environment, tools and boundaries, and `REGISTRY.md` with the table and the maintainer's step for creating a routine. |
| `/kit-dev` (project skill in `.claude/skills/`, not shipped) | Maintainer guide for this repo, including how to add a routine. |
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
   The plugin's `hooks/hooks.json` registers the SessionStart doctor and `preflight.mjs --parent-only`.

4. Commit `.claude/shopify-app.json`, `.claude/hooks/kit/` and `.claude/settings.json`. Run `/shopify-app-kit:doctor`
   in a new session; it should report no drift.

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
The doctor flags hook headers whose `# shopify-app-kit vX.Y.Z` line no longer matches `kit.version`. Point the
manifest's optional `$schema` at the newest tag
(`https://raw.githubusercontent.com/loboroboticos/shopify-app-kit/v<version>/schemas/shopify-app.v1.schema.json`).

## Companion plugins

The kit has two companions and never overlaps them. Shopify's official `shopify-ai-toolkit` plugin answers what
the platform does (Admin API docs and schema search, the CLI reference, the pre-submission compliance check);
the kit answers what this repo's manifest requires, and a kit skill calls the companion for platform facts and
says "unverified" without it. The graphify companion and its `graphify-refresh` routine are deprecated in 0.23.0.

```bash
claude plugin install shopify-ai-toolkit@claude-plugins-official
```

In a consumer scaffolded from `templates/`, `.claude/hooks/kit-bootstrap.sh` installs the kit release `kit.version` names and the Shopify companion in a remote session
and writes the Shopify companion's telemetry opt-out; the doctor notes a missing companion and never blocks. The
split, where the kit's skills call each companion, the `graph` branch convention and the opt-out are in
`skills/doctor/references/companion.md`.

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

Keys the doctor prints and the skills and review agents read (no guard behaviour):

| Key | Values | Read by |
| --- | --- | --- |
| `auth.expiringOfflineTokens` | boolean | The app runs `future.expiringOfflineAccessTokens` and its session table carries `refreshToken` and `refreshTokenExpires`. Which apps must and from when, and how pre-flag installs migrate: `tenancy`'s `expiring-tokens.md` ("Migrating existing installs"). `doctor` prints it; `tenancy` and `prisma-migration-reviewer` check the flag and the columns. |
| `billing.method` | `billing-api` / `app-pricing` / `none` | App Pricing (the successor of Managed Pricing) is the default for public apps and public-apps-only, delivers no subscription webhooks (status comes from the Partner Active Subscription API); the Billing API is legacy but functional and public-apps-only too; a custom-distribution app cannot bill through Shopify. `doctor` prints it; `release` and the billing rule seed read it. |
| `docs.adrDir`, `docs.mapFile`, `docs.mapHeading` | repo-relative paths and a heading | Where the ADR series and the docs map live; `docs-owner` and the templates' `docs-consistency` test read them. |
| `classify.provider`, `classify.labelSets`, `classify.budget`, `classify.defaultEscalateThreshold` | `jev`; a label-set registry; a per-tenant `monthlyCap`; a 0..1 floor | How the app calls a classifier: the `classify` skill reads the section, `classifier-reviewer` checks each call names a declared label set, is budgeted and gated on confidence. Absent means the app classifies nothing. |
| `review.guarded`, `review.guardedExcept`, `review.ui`, `review.approvers`, `review.independentFor`, `review.models` | globs (`guardedExcept`: files under `guarded` that do not raise pr-check's guarded floor); logins (`approvers`: typed comments count as the maintainer's); `independentFor` is deprecated, use `guarded`; globs; `{ "default", "mechanical", "<agent>": model }` | The review gate requires an independent review when a changed file matches these or the derived set (`paths.webhookHandlers`, `paths.appTomls`, `paths.prisma`, `paths.extensions`, the gate's own files, any workflow and the manifest); `node <kit>/hooks/review-gate.mjs globs` prints the set. `models` is what the review skills pass to the agents they launch (`review-gate.mjs models` maps it to the workflows' `args.models`); unset, every reviewer runs on `sonnet` and every scoping pass on `haiku` (plan-review's on `sonnet`). |
| `kit.portfolioId`, `kit.routines` | an opaque id; routine file names under the kit's `routines/`; each matching its `pattern` in the schema | The doctor prints both, validates them against the schema and reports an entry that is not a consumer routine its kit version ships; a cross-repo routine discovers the product by the id (`routines/REGISTRY.md`, "Discovering the portfolio"). |

`operator-only` blocks tell the session to ask the maintainer to run the command from their terminal.
Block messages start with `Blocked by shopify-app-kit/<hook>:` and end with
`Cases: shopify-app-kit test/hooks.test.mjs (vX.Y.Z).` so a consumer can trace any block to a test case.

Manifest lookup order: `$SHOPIFY_APP_KIT_MANIFEST`, then `$CLAUDE_PROJECT_DIR/.claude/shopify-app.json`, then the
nearest `.claude/shopify-app.json` walking up from the command's working directory. The consumer root is the
manifest's grandparent (or `$SHOPIFY_APP_KIT_ROOT` / `$CLAUDE_PROJECT_DIR` when the manifest lives elsewhere).

## Reviewing a branch

`/shopify-app-kit:review [base | PR number]` picks the base from the manifest (`branches.default`, or
`promotion.to` when you are on the promotion branch), gathers the diff, and launches `review-correctness` and
`review-quality` (plus `classifier-reviewer` when the manifest declares `classify`) in parallel with the manifest,
diff and changed files in their prompts. Each returns prioritized
findings with file:line evidence; the skill dedupes them and reports one verdict (`block`, `changes-needed`,
`approve`) with a per-section manifest checklist. The agents are read-only and never post to the PR unless asked.

The manifest is what makes the review specific: the correctness agent knows which files must pin
`apiVersion.expected`, which webhook topics need handlers, which scopes are allowed, whether billing is live,
whether queries must be shop-scoped by hand, and which workflows are protected. The quality agent knows where the
app's canonical layers live and what file-size limit `checks.fileSize` enforces. Sections missing from the manifest
are skipped, and without a manifest the review runs in generic mode.

### Review roster

Beyond the two agents the `review` skill launches, the kit ships a roster of single-lens reviewers, each read-only,
each reporting findings on one shape (`blocker | major | minor | note`, a one-line claim, `file:line` or plan-section
evidence, a proposed fix) so a later pass can dedupe them. Every one reads `.claude/shopify-app.json` first and works
from a plan file or PR description plus the diff against `origin/<branches.default>`, so "review this branch" and a
checkout are enough to launch it (`subagent_type: "shopify-app-kit:<name>"`).

- **Before building, on a plan:** `design-review-architecture`, `design-review-feasibility`,
  `design-review-product-intent`, `design-review-risk-governance`. Is the plan sound, buildable, the right thing, safe.
  `/shopify-app-kit:plan-review` runs all four and merges the findings.
- **Before a PR, on a diff:** `qa-review-security-governance`, `qa-review-spec-conformance`,
  `qa-review-technical-integrity`, `qa-review-usability`, `qa-review-divergence-hunter`, `review-quality` (structure
  only; technical-integrity keeps performance), plus the two stack reviewers `prisma-migration-reviewer` and
  `storefront-extension-reviewer`, and `review-correctness` in independent mode. `/shopify-app-kit:pre-pr-review` runs them.
- **Before a promotion PR, on the range:** `/shopify-app-kit:release-readiness` runs one dimension per manifest
  section (API version, webhooks, migrations, branch model, billing, extensions, App Store review), each as one of
  the agents above, and returns a verdict with the PR-body checklist.
- **`/shopify-app-kit:review`** still launches `review-correctness` and `review-quality`; Shopify Admin API coverage
  (version pins, webhook parity, scopes, compliance, billing, `userErrors`, session tokens) stays in
  `review-correctness`.

The `design-review-*` and `qa-review-*` personas are ported from the
[Engine template](https://github.com/StarshipSuperjam/engine-template) with its orchestrator, packets and memory
servers rewritten into the plan file, the PR description, the diff and the manifest (the port rules:
`.claude/skills/kit-dev/references/personas.md`).

### The pre-pr-review workflow

`/shopify-app-kit:pre-pr-review [base | { "base", "pr", "reviewers", "all", "models" }]` runs the diff-stage roster in one
go (`workflows/pre-pr-review.js`, plain JavaScript loaded from the plugin): one cheap scoping agent picks the base
the way the review skill does and lists the changed files; the roster runs in parallel (the stack reviewers only
when the diff touches their files; `all: true` forces both); findings on the same file within three lines, or on
the same section when there is no file, merge into one; each blocker and major (up to twelve, the rest reported
unverified) goes to a read-only skeptic, and a refuted finding stays as a `note` with the reason; the verdict is
`block` on a surviving blocker, `changes-needed` on a major or a reviewer that returned nothing, else `approve`.
Nothing is posted to the PR and no file is modified.

### The release-readiness and plan-review workflows

`/shopify-app-kit:release-readiness [{ "base", "head", "pr", "dimensions", "models" }]` has the same three-phase shape,
applied to the promotion range (`branches.promotion.from` against `.to`, or the arguments). Only the dimensions
the manifest enables run, each as one read-only kit agent: `api-version` (every pin file and toml carries
`apiVersion.expected`), `webhooks` (every subscription has a handler; compliance handlers present), `migrations`
(only when the range touches `paths.prisma`: no destructive operation without a PR-body acknowledgement),
`branch-model` (the range is exactly the promotion pair; protected workflows untouched or reviewed), `billing`
(only when `billing.live`: no tier, price or name change without it being called out), `extension` (only when
`paths.extensions` is non-empty) and `app-store-review` (unless `app.kind` is `custom-app`: `review-correctness`'s
auth and scope checks over the whole checkout, the companion summary and the design walk left to the PR). The verdict is `no-go` on a surviving blocker, `go` only when every
dimension ran clean, else `go-with-notes`; the result carries the release checklist for the promotion PR body,
ticked where a dimension passed or does not apply. The `release` skill runs it before opening the promotion PR.

`/shopify-app-kit:plan-review <plan file | PR number | #issue | { "plan", "pr", "issue", "reviewers", "models" }>` runs the
four `design-review-*` agents on a plan that has not been built, with the manifest facts it touches and the ADR
directory in their prompts; findings on the same section merge into one carrying both claims; the verdict is
`rethink` on a surviving blocker, `revise` on a major or an uncovered lens, else `sound`, and the decisions the
plan should record as ADRs (findings tagged `adr: true`) are listed separately.

Every `agent()` call in the three workflows names its model by role: `judgment` (`sonnet`) for the four
`design-review-*` agents, `qa-review-divergence-hunter` and `qa-review-security-governance`; `scope` (`haiku`,
`sonnet` in plan-review); `reviewer` and `skeptic` (`sonnet`). `"models": { "scope", "reviewer", "skeptic",
"judgment" }` overrides any role and an agent-name key that agent only; the manifest's `review.models` reaches a
workflow that way (`node <kit>/hooks/review-gate.mjs models`).

### The review gate

Every review writes a receipt into the PR body (`skills/review/references/receipt.md`: the format, `splice`, deltas).
The commit status `shopify-app-kit/review-gate` fails a PR into `branches.default` when the receipt is missing or
malformed, names another commit than the head (a `delta` chained to an earlier full review re-checks only the fix
commits), says `block`, or when an `independentFor` path changed without an independent chain ending at the head: each
link a standing COMMENT review on that PR and commit, by an owner, member or collaborator (`MEMBER` includes org members
without write access), whose own body carries the matching receipt. A PR whose author has none of those roles, bots
such as Dependabot included, needs that chain whatever it touches. `changes-needed` passes with a warning.

Security: `pull_request_target` runs the base branch's workflow, script and manifest, so a PR cannot weaken the gate;
no job checks out or runs PR code or uses a secret. The `gate` job reads only (`contents`, `pull-requests`, `issues`);
a `status` job holding only `statuses: write` posts the verdict, because a PR's own job named `gate` could shadow a
required job check while a fork's token cannot post a status. A writer's branch workflow can still overwrite it (visible
in the PR's workflow diff and runs); an org ruleset requiring this workflow closes that. Gate outside contributors' runs.

Override, for an emergency: a PR comment by an owner, member or collaborator with the line
`Review-gate override <head sha>: <reason>`, then the label `review-gate:override` (the label event runs the gate; a
comment alone does not: after a late comment, re-apply the label or re-run the job). A push needs a new comment; the
job summary names the commenter and the reason. Every session may post as one account, so the commenter may be the PR
author. A dismissed review or a base manifest change does not re-run the gate on open PRs either: re-run it by hand.

What it proves: a session reviewed this commit and recorded it; a role-holder's receipt attests, not proves. Independence
is a fresh session without the author's context plus the maintainer's merge, not who starts it or which account.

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
body says what closing it needs. Scheduled Claude Code Routines are the workforce.

- **`labels.json`** is the label set: `code only` (a PR closes it), the agent rungs `agent:ci` (an Actions
  workflow with the repo's existing secrets), `agent:cloud` (reaches the store, no login) and `agent:local` (the
  maintainer's logged-in machine), the human rungs `human:bootstrap` (a one-time maintainer action whose Unlocks
  become agent work), `human:decision` (answered by a `decision:` comment), `human:account` and `human:legal`;
  `p1`/`p2`/`p3`; `roi:5`…`roi:1`; `lane:trivial`, `lane:standard`, `lane:complex`, `lane:ui`, `lane:guarded`; `launch-gate`, `blocked`, `hold`, `live-run-owed`, `review-gate:override`, `deploy`; `relayed-by-agent`, `platform`, `qa`, `dependencies`, `bug`,
  `documentation`. Its `ladder` array is the executor order. `node scripts/sync-labels.mjs [--repo <owner>/<repo>]
  [--dry-run]` creates or updates them with `gh label create --force` and never deletes one.
- **`issue-filing`** (model-invocable) applies the ten rules in `skills/issue-filing/references/rules.md`: the
  least-privileged executor that can close it (R1), a "Close condition needs" line or no label (R2), decompose
  at filing (R3), bootstraps titled `Bootstrap: <what> → <where>` that name where a value goes and what they
  unlock (R4), decisions with options and a reversible default (R5), irreversibility beats the ladder (R6), a
  `human:*` issue closes once its human work is done, never by a routine (R7), score in the same pass (R8),
  CI-filed issues deduped on the title prefix with no traces attached (R9), no secret in an issue (R10). The
  pinned "maintainer's queue" issue the triage routine rewrites is exempt from the labels (rules.md, "The queue
  exemption").
- **`routines/`** holds the prompt texts, one file each with cadence, environment, tools, what it may touch and
  what it never does, then the prompt verbatim: `triage` (weekly: lint, decisions, closed bootstraps, stale
  scheduled workflows, re-score, rewrite the queue issue), `nuclear-review` (weekly: the `review` skill over
  the week's merged diff, findings filed as issues, never a PR), `pr-steward` (daily: agent-owned PRs driven to
  green, never merged), `kit-health` (monthly: the doctor, the kit version against the latest tag, the API
  version's support window, library majors across the portfolio), `graphify-refresh` (deprecated in 0.23.0), `dependency-wave` (weekly: High/Critical advisories and deferred majors in one
  issue), `dev-parity` (weekly, only where the manifest has a beta target and a dev config: the paired configs,
  the beta deploys, each host's readiness, the monthly human checklist), `kit-tidy` (weekly, on the kit itself:
  duplicated prose, things nothing reads, the size trend, docs that restate a test, the portfolio's kit
  versions; one PR of mechanical drift). Every consumer prompt reads `.claude/shopify-app.json` and `labels.json`
  first, derives the repo from the git remote, never closes a `human:*` issue, never dispatches a workflow in
  `deploy.protectedWorkflows`, and opens at most one PR per run. `routines/REGISTRY.md` has the table and the
  maintainer's step: one routine per prompt per repo, made on the claude.ai routines page, never from inside a session.
- **The portfolio is discovered, never listed.** Each consumer's manifest declares `kit.portfolioId` (an opaque
  id, never a name) and `kit.routines`; a cross-repo routine reads the repositories attached to it, whatever
  the owner (`kit-tidy` carries every consumer), and keeps the ones carrying the id. Nothing private is written anywhere in the kit.

`test/labels.test.mjs` and `test/routines.test.mjs` keep the set and the prompts in shape.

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
claude --plugin-dir .                # /shopify-app-kit:doctor should be listed
```

See `/kit-dev` (.claude/skills/kit-dev/SKILL.md) for how to add hooks, skills, agents and routines, and
how to release. Any change under `skills/`, `agents/`, `hooks/`, `workflows/`, `schemas/`, `lessons/`
or `.claude-plugin/` needs a version bump; CI checks it on PRs to `main`.

Releases are tagged on merge: `.github/workflows/release-tag.yml` runs on every push to `main`, reads the version
from `.claude-plugin/plugin.json`, creates the annotated tag `v<version>` if it does not exist, and publishes a
GitHub Release whose notes are that version's `CHANGELOG.md` section. Never push a kit tag by hand.

## License

MIT (see `LICENSE`). The two review agents are adapted from Cursor's Thermos plugin, also MIT; its notice is
reproduced in the third-party section of `LICENSE`.
