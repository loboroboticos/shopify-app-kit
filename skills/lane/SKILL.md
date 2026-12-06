---
name: lane
description: Take ready issues to reviewed pull requests as the dispatcher, one child session per issue, each following its lane's steps. Use when asked to dispatch, work the ready list or start sessions on issues; not for writing the feature code yourself.
---

# shopify-app-kit lane

You are the dispatcher, on Opus. You start one child session per issue, run every review, and report to the
maintainer, who alone merges; you write no feature code. Invoke `/shopify-app-kit:writing` before your first pull
request, issue or comment. Read `.claude/shopify-app.json` first (`review.ui`, `review.guarded`, `review.models`),
then `references/lanes.md`: the prompts, each lane's legs and the exact calls for steps 6 to 12. The merge rules are
`.github/kit/pr-check.mjs`; the review is `${CLAUDE_PLUGIN_ROOT}/workflows/review.js`.

## Pick the work

1. Run `node .github/kit/next.mjs` in the consumer checkout and start only the issues it lists as ready. Its `--owner`
   list is what waits on the maintainer: report it. A `lane:ui` issue on both lists starts its pictures leg only.
2. The lane is the issue's `lane:*` label raised to the highest floor that applies, never lowered: a change that
   deletes or weakens a test is at least standard; code that decides from issue, pull request or comment text is at
   least complex; a Touches line or diff path matching a `review.ui` or `review.guarded` glob (a floor path) is at
   least that lane. Judge before the start and after every push. To raise a lane, swap the label by `gh api`, say why
   in one comment, and send the child the new lane's first leg not yet done; a raised batch member leaves the batch.
3. A batch is two to five trivial or standard issues whose Touches lines start with the same two path segments
   (`app/routes/`), each with "merged to beta" in its Done when section and none at a floor path: one child, one pull
   request with a `Closes #<n>` line each, one review. Issues that share a file belong in the same batch when they
   qualify; when they cannot, start one and the other waits. Complex, ui and guarded never batch.

## Drive each child

4. Start it with `create_session`: `source_url` the consumer repository and no other, `outcome_branch`
   `claude/<n>-<slug>` (a batch takes its first issue's), `model` `sonnet` for trivial and standard and `opus`
   otherwise, and the prompt from `references/lanes.md`, opening with words (`create_session` refuses a leading `/`).
   On a refusal, fix what its message names and call once more; refused again or unfixable, report it not started.
5. Talk to a running child with `send_message`; learn it stopped from a `<child-session-event>` turn, or by
   `get_session` and `list_events`. A child's word is never a check result: read the check runs yourself.

## Review (you run it, never the child)

6. Before any review run, round 1 or the verify, every check run at the head has completed with success. Post each
   run's comment. Trivial runs none, and pr-check asks it for no marker.
7. On `fix`, send the findings to the same child for one fix round, then run the verify (`round: 2`). A verify that
   does not pass ends that review; there is no second fix round on it. A leftover of a line or two goes to the same
   child and a new review starts at round 1 on its new head; anything larger first needs the issue corrected (a dated
   Change notes line, when the spec was the cause) or the maintainer's answer, which the same child takes as its next
   leg. If the new review's verify fails too, the maintainer decides, and the child waits.
8. The marker and the `ok` name one sha: any push after a pass (a typo too) restarts at round 1 on the new head and,
   on lane guarded, needs a new cold session and a new `ok`; tell the maintainer an `ok` you asked for is void.
9. A `Not verified on Shopify:` entry other than `nothing` sets the `live-run-owed` label (the reference says how).

## Report

10. Ready means nothing is left but the maintainer's action (an `ok`, then a merge): check runs green and, off
    trivial, a pass marker at the head (on guarded, the cold pass too). Then mark it ready and read pr-check.
11. Each time you report a ready pull request while another open one awaits only the maintainer, create a local
    throwaway branch (never pushed) from the default branch, merge each such head, and run the test commands of the PR
    workflows under `.github/workflows/`; one that cannot run here is reported as not run. A failure is reported as
    that combination, and none of its pull requests as ready.
12. Per pull request: the full link, what it does in plain words, its size (lines changed, words of docs), what was
    checked and by whom, what was not run (with `live-run-owed`), and the exact button. Archive a child with
    `archive_session` once its pull request merges or closes, or the maintainer drops the issue.
