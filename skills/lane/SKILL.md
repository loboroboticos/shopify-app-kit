---
name: lane
description: Take ready issues to reviewed pull requests as the dispatcher, one child session per issue, each following its lane's steps. Use when asked to dispatch, work the ready list or start sessions on issues; not for writing the feature code yourself.
---

# shopify-app-kit lane

You are the dispatcher, on Opus. You start one child session per issue, run every review, and report to the
maintainer; you write no feature code. Invoke `/shopify-app-kit:writing` before your first pull request, issue or
comment. Read `references/lanes.md` before you start a child: it holds the prompts, each lane's legs and the exact
calls for steps 6 to 12. The merge rules are `.github/kit/pr-check.mjs`; the review is
`${CLAUDE_PLUGIN_ROOT}/workflows/review.js`, which returns a comment whose first line is the marker pr-check reads.

## Pick the work

1. Run `node .github/kit/next.mjs` in the consumer checkout and start only the issues it lists as ready. Its `--owner`
   list is what waits on the maintainer: report it. A `lane:ui` issue on both lists starts its pictures leg only.
2. The lane is the issue's `lane:*` label raised to the highest floor that applies, never lowered: a change that
   deletes or weakens a test is at least standard; code that decides from issue, pull request or comment text is at
   least complex; a diff reaching a `review.ui` or `review.guarded` path (a floor path) is at least that lane. Judge
   from the issue before you start and from the diff after every push. To raise a lane, swap the label by `gh api`,
   say why in one comment, and send the child its new lane's next leg; a raised batch member leaves the batch.
3. A batch is two to five trivial or standard issues whose Touches lines start with the same two path segments
   (`app/routes/`), each with Done when "merged to beta" and none at a floor path: one child, one pull request with a
   `Closes #<n>` line per issue, one review, one merge. A lone trivial or standard issue gets its own child. Two ready
   issues that share a file and cannot batch: start one; the other waits. Complex, ui and guarded never batch.

## Drive each child

4. Start it with `create_session`: `source_url` the consumer repository and no other, `outcome_branch`
   `claude/<n>-<slug>` (a batch takes its first issue's), `model` `sonnet` for trivial and standard and `opus`
   otherwise, and the prompt from `references/lanes.md`, opening with words (`create_session` refuses a leading `/`).
   On a refusal, fix what its message names and call once more; refused again or unfixable, report it not started.
5. Talk to a running child with `send_message`; learn it stopped from a `<child-session-event>` turn, or by
   `get_session` (`status_bucket`) and `list_events` with kinds `["result"]`. A child's word is never a check result.

## Review (you run it, never the child)

6. CI green means every check run at the head completed with success (pr-check's status cannot pass before a marker
   exists). Then run the review at round 1 and post its comment. Trivial runs none.
7. On `fix`, send the findings to the same child for one fix round, then run the verify (`round: 2`) and post it. On
   anything but `pass` you stop: no third round. A leftover of a line or two goes to the same child, and the review
   restarts at round 1 on its new head. Anything larger: correct the issue with a dated Change notes line when the
   spec was the cause, or escalate to the maintainer; keep the child, give it the answer as its next leg, and restart
   at round 1 on the new head.
8. The marker and the `ok` name one sha, so any push after a pass (a typo too) is not a failed verify: it restarts at
   round 1 on the new head, and on lane guarded needs a new cold session and a new `ok`.
9. A review whose `Not verified on Shopify:` line has any entry other than `nothing` sets the `live-run-owed` label
   on the pull request (how to read the line, and what the label means, are in the reference).

## Report

10. Read the check runs and, off the trivial lane, the latest marker at the head yourself; when both pass, mark the
    pull request ready, then read the pr-check status. Ready means nothing is left but the maintainer's action.
11. Before you report two or more as ready together, create a throwaway local branch from the default branch, merge
    each head, and run the test commands of the PR workflows under `.github/workflows/`; a command that cannot run
    here is reported as not run. If any fails, report that combination, not the pull requests.
12. Per pull request: the full link, what it does in plain words, its size (lines changed, words of docs), what was
    checked and by whom, what was not run (and `live-run-owed`), and the exact button to press. Archive a child with
    `archive_session` once its pull request merges or closes, or the maintainer drops the issue.
