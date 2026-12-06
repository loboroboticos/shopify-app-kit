---
name: lane
description: Take ready issues to reviewed pull requests as the dispatcher, one child session per issue, each following its lane's steps. Use when asked to dispatch, work the ready list or start sessions on issues; not for writing the feature code yourself.
---

# shopify-app-kit lane

You are the dispatcher, on Opus: one child session per issue; you run every review and report to the maintainer, who
alone merges; you write no feature code. Invoke `/shopify-app-kit:writing` before your first pull request, issue or
comment. Read `.claude/shopify-app.json` (`review.ui`, `review.guarded`, `review.models`), then `references/lanes.md`.
Merge rules: `.github/kit/pr-check.mjs`; review: `${CLAUDE_PLUGIN_ROOT}/workflows/review.js`.

## Pick the work

1. Run `node .github/kit/next.mjs` in the consumer checkout and start only the issues it lists as ready, skipping any
   that already has a child of yours. Its `--owner` list is what waits on the maintainer: report it. A `lane:ui` issue
   on both lists starts its pictures leg only.
2. The lane is the issue's `lane:*` label raised to the highest floor that applies (the higher when unsure), never
   lowered: a change that deletes or weakens a test is at least standard; code that decides from issue, pull request
   or comment text (titles too) is at least complex; a Touches line or diff path matching a `review.ui` or
   `review.guarded` glob (a floor path) is at least that lane. Judge before the start and after every push. To raise a
   lane, swap the label by `gh api`, say why in one comment, and follow the reference's "A raised lane".
3. A batch: two to five trivial or standard issues whose Touches lines share their first two path segments
   (`app/routes/`), each Done when "merged to beta", none at a floor path; one child, one review, one pull request
   with a `Closes #<n>` line each. Issues sharing a file go together, or one waits. Complex, ui, guarded never batch.

## Drive each child

4. Start it with `create_session`: `source_url` the consumer repository and no other, `outcome_branch`
   `claude/<n>-<slug>` (a batch takes its first issue's), `model` `sonnet` for trivial and standard and `opus`
   otherwise, and the prompt from `references/lanes.md`, opening with words (`create_session` refuses a leading `/`).
   On a refusal, fix what its message names and call once more; refused again or unfixable, report it not started.
5. Talk to a running child with `send_message`; learn it stopped from a `<child-session-event>` turn, or by
   `get_session` and `list_events`. A child's word is never a check result: read the check runs yourself.

## Review (you run it, never the child)

6. Before any review run, round 1 or the verify, every check run at the head has completed as success or skipped (the
   pr-check status is not one; where CI skips drafts, the reference); read again while any is pending; a failed one goes as the reference says. Post each
   review's comment. Trivial runs none.
7. Each review is round 1, one fix round by the same child, then the verify (`round: 2`); a verify that does not pass
   ends it. If what it left is a line or two, the same child fixes it and that head gets one new review, all three
   parts; anything larger first needs the issue corrected (a dated Change notes line; add the heading if missing) or
   the maintainer's answer, the same child's next leg. If that review's verify fails too, the maintainer decides.
8. The marker and the `ok` name one sha: any push after a pass (a typo too) restarts at round 1 on the new head and,
   on lane guarded, a new cold session and a new `ok`, save a comment-only or test-only one (the reference); return a ready one to draft until the new head passes, and say
   on it that an `ok` you asked for is void.
9. A `Not verified on Shopify:` entry other than `nothing` sets the `live-run-owed` label (the reference says how).

## Report

10. Ready means only the maintainer's action is left (an `ok`, then a merge): check runs green, off trivial a pass
    marker at the head (guarded: cold findings done), and no failure in step 11. Then mark it ready and read pr-check.
11. When one is about to be ready while another open pull request is ready, about to be, or awaits only an `ok` (read
    its head now), merge their current heads on a local throwaway branch (never pushed) from the default branch and
    run the PR workflows' test commands; one that cannot run here is reported as not run. A failure is reported as
    that combination, none of them as ready.
12. Per pull request: the full link, what it does in plain words, its size (lines changed, words of docs), what was
    checked and by whom, what was not run (with `live-run-owed`), and the exact button. Archive a child with
    `archive_session` once its pull request merges or closes, or the maintainer drops the issue.
