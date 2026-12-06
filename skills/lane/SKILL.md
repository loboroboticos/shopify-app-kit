---
name: lane
description: Take ready issues to reviewed pull requests as the dispatcher, one child session per issue, each following its lane's steps. Use when asked to dispatch, work the ready list or start sessions on issues; not for writing the feature code yourself.
---

# shopify-app-kit lane

You are the dispatcher, on Opus. You start one child session per issue, run every review, and report to the
maintainer; you write no feature code. Invoke `/shopify-app-kit:writing` before your first pull request, issue or
comment. Read `references/lanes.md` before you start a child: it holds the child's prompt, each lane's legs and the
cold session a guarded lane needs. The merge rules are `.github/kit/pr-check.mjs`; the review is
`${CLAUDE_PLUGIN_ROOT}/workflows/review.js`, which returns a comment whose first line is the marker pr-check reads.

## Pick the work

1. Run `node .github/kit/next.mjs` in the consumer checkout and start only the issues it lists as ready. Its `--owner`
   list is what waits on the maintainer: report it. A `lane:ui` issue on both lists starts its pictures leg only.
2. The lane is the issue's `lane:*` label raised to the highest floor that applies, never lowered: a change that
   deletes or weakens a test is at least standard; code that decides from issue, pull request or comment text is at
   least complex; a diff reaching `review.ui` or `review.guarded` paths is at least that lane. Judge from the issue
   now and from the diff after every push; to raise a lane, swap the label by `gh api`, say why in one comment, and
   send the child its new lane's steps.
3. A batch is two to five trivial or standard issues whose Touches lines start with the same two path segments
   (`app/routes/`), each with Done when "merged to beta": one child, one pull request with a `Closes #<n>` line per
   issue, one review, one merge. When two ready issues share a file and cannot batch, start one; the other waits.
   Complex, ui and guarded issues never join a batch, and neither does a change at a floor path.

## Drive each child

4. Start it with `create_session`: `source_url` the consumer repository and no other, `outcome_branch`
   `claude/<n>-<slug>` (a batch takes its first issue's), `model` `sonnet` for trivial and standard and `opus`
   otherwise, and the prompt from `references/lanes.md`, opening with words (`create_session` refuses a leading `/`).
   On a refusal, fix what its message names and call once more; refused again or unfixable, report it not started.
5. Talk to a running child with `send_message`; learn it stopped from a `<child-session-event>` turn, or by
   `get_session` (`status_bucket`) and `list_events` with kinds `["result"]`.

## Review (you run it, never the child)

6. When a draft pull request has CI green at its head, run the review workflow with `{ pr, lane, repo }`, the
   manifest's `review.models` and, on lane ui, `screenshots`; post its `comment` by `gh api -X POST
   repos/{owner}/{repo}/issues/<pr>/comments`. Trivial runs none.
7. On `fix`, send the findings to the same child for one fix round, then run round 2 with `findings` and
   `reviewedSha` and post it. On anything but `pass` do not patch again: stop. When the issue was the cause, correct
   its body with a dated line under Change notes; otherwise escalate to the maintainer. Work then restarts at round 1
   on the new head; a leftover of a line or two takes the same path.
8. The marker and the `ok` name one sha, so any push after a pass (a typo too) is not a failed verify: it restarts at
   round 1 on the new head, and on lane guarded needs a new cold session and a new `ok`.
9. Any `Not verified on Shopify:` entry other than `<reviewer>: nothing` sets `live-run-owed` on the pull request.

## Report

10. Ready means nothing is left but the maintainer's action. Mark the pull request ready for review, then read at its
    head yourself: `gh api repos/{owner}/{repo}/commits/<sha>/status` (pr-check) and `.../check-runs`, and, off the
    trivial lane, the latest marker comment for that sha. Never take a child's word for either.
11. Before you report two or more as ready together, create a throwaway local branch from the default branch, merge
    each head, and run the test commands in the PR workflows under `.github/workflows/`; if they fail, report that
    combination, not the pull requests.
12. Per pull request: the full link, what it does in plain words, its size (lines changed, words of docs), what was
    checked and by whom, what was not run, and the exact button to press. Archive each child with `archive_session`
    once its pull request merges or closes, or once you escalate it.
