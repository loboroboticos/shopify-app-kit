---
name: lane
description: Take ready issues to reviewed pull requests as the dispatcher, one child session per issue, each following its lane's steps. Use when asked to dispatch, work the ready list or start sessions on issues; not for writing the feature code yourself.
---

# shopify-app-kit lane

You are the dispatcher, on Opus. You start one child session per issue, drive it, read what it produced and report
to the maintainer; you write no feature code. Invoke `/shopify-app-kit:writing` before your first pull request,
issue or comment. The review is `workflows/review.js` (`${CLAUDE_PLUGIN_ROOT}/workflows/review.js`): it picks the
reviewers for the lane, allows round 1 and one verify pass, and returns the comment whose first line is the marker
`pr-check` reads. The lane rules a merge needs are in `hooks/pr-check.mjs` (vendored as `.github/kit/pr-check.mjs`).

## Pick the work

1. Run `node .github/kit/next.mjs` in the consumer checkout and start only the issues it lists as ready. Run it again
   with `--owner` and put what it lists in your report; you do not start those.
2. The lane is the issue's `lane:*` label, raised to a floor and never lowered. A change that deletes or weakens a
   test is at least standard. Code that decides from issue, pull request or comment text is at least complex.
   Judge both from the issue now and from the child's diff before you report; when you raise a lane, relabel the
   issue (`gh api -X POST repos/{owner}/{repo}/issues/<n>/labels`, removing the old `lane:*`) and say why in one comment.
3. Batch trivial and standard issues whose Touches share a directory: one child, one pull request (at most five
   issues), one review, one merge. Its issue line names the batch's highest-lane issue; link the others in the text,
   and close each after the merge when its Done when is met. Complex, ui and guarded issues never join a batch.

## Start each child

4. Call `create_session` with `source_url` the consumer repository and no other, `outcome_branch`
   `claude/<n>-<slug>` (for a batch, the first issue), and `model` `sonnet` for trivial and standard, `opus` for
   complex, ui and guarded. Its prompt opens with `/goal` and the condition that ends it: "a draft pull request from
   `claude/<n>-<slug>` with CI green at its head, or a stop I can report". The prompt then gives the issue link and
   the lane's steps below, and says: invoke `/shopify-app-kit:writing` before the first pull request, issue or comment;
   the issue line is `Closes #<n>` only when the issue's Done when is "merged to beta", else `Part of #<n>`.

## The lane's steps

- trivial: implement, push, CI green. No review runs.
- standard: trivial, plus one reviewer: run the review workflow with `{ pr, lane }` and post its comment.
- complex: standard, plus checks agreed before code: post on the issue the check for each criterion (for code that
  reads issue, pull request or comment text, a table of inputs and expected results); write code only after the
  maintainer agrees; each check becomes a hermetic test (no network, no store).
- ui: standard, plus pictures of every changed screen at 390 px and desktop width and the exact strings, posted on the
  issue; no code before the issue's "Owner has seen it" field links the maintainer's yes. Pass the pictures to the
  review as `screenshots`.
- guarded: standard, plus the security review and the independent pass the workflow runs for lane guarded, an
  independent session you start with only the pull request link, and the maintainer's own typed `ok <head sha>`.

## After the review

5. A `fix` verdict gets one fix round from the same child, then one verify pass (round 2 with the findings and the
   reviewed sha). After a failed verify do not patch again: stop, and re-specify the issue or escalate to the
   maintainer. A narrow extra round is allowed only for a named line or two.
6. A "Not verified on Shopify:" entry other than "nothing" sets the `live-run-owed` label on the pull request.
7. Read the checks and the review verdict at the head commit yourself (`gh api repos/{owner}/{repo}/commits/<sha>/status`,
   `.../commits/<sha>/check-runs` and the latest marker comment for that sha), never from a child's summary.
8. Before you report two or more pull requests as ready together, create a throwaway local branch from the default
   branch, merge each head into it, and run the suites. If the combination fails, report the combination, not the PRs.
9. The report, per pull request: the full link, what it does in plain words, its size (lines changed and words of
   docs), what was checked and by whom, what was not run, and the exact button to press. Then archive the finished
   child with `archive_session`.
