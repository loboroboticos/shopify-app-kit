---
name: release
description: Drive a Shopify app release the way this repo's .claude/shopify-app.json allows it. Walks a readiness checklist against the promotion range, opens the promotion PR (never merges it), releases extensions with the deploy config or says the step is operator-only, explains how the server ships from its branch, prints the scale-to-zero and deploy steps as a checklist for the maintainer, and warns before any live billing action. Use when asked to release, promote, ship, deploy, or cut a version of the app, or when the operator wants a release checklist.
disable-model-invocation: true
allowed-tools: Read, Grep, Glob, Bash(git *), Bash(jq *), Bash(shopify app versions *), Bash(curl *)
argument-hint: "[beta|extension|server]"
---

# shopify-app-kit release

Three surfaces: a promotion PR a human merges, an extension release through the CLI, a server release a workflow
performs on push. Never merge, never run a protected workflow by hand, never touch live billing, never run a production scale or deploy command: print it for the maintainer.

## Steps

1. **Read the manifest.** From the repo's `.claude/shopify-app.json` take `branches` (default,
   protected, promotion), `deploy` (targets, protectedWorkflows, scaleToZeroBeforeMigrate), `billing` (live,
   testFlag, method), `shopifyCli.configs.deploy`, `shopifyCli.deployPolicy`, `app.handles` and `paths.extensions`.

2. **Readiness.** Walk the checklist in step 7 against the promotion range (`git diff <promotion.to>...<promotion.from>`)
   first. A line that fails means do not open the PR: report it and stop. Otherwise the checklist goes into the PR body
   (step 3). For a public app (`app.kind` is not `custom-app`) it also asks for the companion's `shopify-app-store-review`
   skill: run it and attach its summary, or say the companion is not installed.

3. **Promotion (`beta`).** Open the PR with the checklist (step 7) as its body, then
   stop: `gh api -X POST repos/{owner}/{repo}/pulls -f base=<promotion.to> -f head=<promotion.from> -f title=<title> -F body=@<body file>`. The merge is the human gate; the kit's
   `guard-protected-branch` hook blocks merging and pushes to the protected branch, so do not try.

4. **Extension release (`extension`).** When `deployPolicy` is `operator-only`, say so and hand the command to
   the operator. Otherwise print `shopify app deploy --config <configs.deploy>` for the maintainer to run (never run it here), then, once they have, verify: a storefront page that
   renders the extension must carry the released slug `<handle>-<N>` for the production handle in `app.handles`
   in an asset URL; a dev handle there means the wrong registration deployed (`dev-loop`'s `cli-traps.md`).

5. **Server release (`server`).** The server ships when `deploy.targets.<t>.workflow` runs, dispatched by a push
   to its branch, never by `gh workflow run` (the guard blocks protected workflows). Say which branch to push or
   which PR to merge. When the release carries a migration and `deploy.scaleToZeroBeforeMigrate` is true, print as a maintainer
   checklist item to scale the app to zero before the migration step (`fly scale count 0 -a <target.fly>` or the platform's
   equivalent) and back up after; never run it here: a running app swallows webhooks mid-migration (`references/migrations-and-zero-downtime.md`; `guard-migrations` says so too).
   A deploy workflow GitHub has disabled for inactivity never fires; the workflow posture is in `references/ci-posture.md`.

6. **Billing.** When `billing.live` is true, say before any billing-related step that a subscribe, upgrade or
   plan change against the production registration is a real charge to a real merchant. Under `billing.method`
   `billing-api` the only agent-safe billing path is the test flag (`billing.testFlag`) under the dev registration
   (`references/billing-live-posture.md`); under `app-pricing` there is no test flag and no agent-safe billing path.

7. **Checklist.** End with this block, the one source of the release checklist; the operator pastes it into the PR
   body and ticks as they go. Tick a line only where you checked it.
   - [ ] CI green on `<promotion.from>`; migrate diff clean; tripwires green
   - [ ] API version pins agree on `apiVersion.expected`; webhook topics subscribed and handled, compliance handlers present
   - [ ] Range is `<promotion.from>` -> `<promotion.to>`; protected workflows untouched or reviewed
   - [ ] Migrations in this release: count; scale to zero first when `scaleToZeroBeforeMigrate`; server target `<workflow>` on push to `<branch>`
   - [ ] Extension version to release `<handle>-<N>`, verified in an asset URL after deploy (or none)
   - [ ] Billing live: no plan or price change, or the change reviewed; for a public app the App Store review summary attached and the BFS design walk done
   - [ ] No `app dev` session left on the dev registration (run `app dev clean`)

## References

- `references/billing-live-posture.md`: test flag per environment, tier names are data, cache invalidation, the reconcile job, comp ledgers.
- `references/migrations-and-zero-downtime.md`: migrate rehearsal and drift check in CI, migrate through the branch, release command not boot, scale to zero.
- `references/ci-posture.md`: SHA pins, least privilege, concurrency, cron minutes, self-listing paths filters, scheduled-workflow liveness, secret scanning, failure-issue action, one verify gate.
