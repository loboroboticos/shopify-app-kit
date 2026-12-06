# The child's prompt and each lane's legs

A child works in legs. Each leg ends on a condition you state in the prompt in plain words; the child then stops and
says so in one line, and you start the next leg with `send_message` to the same session.

## The prompt

Fill this in and send it as the first message of `create_session`, opening with words, never `/`:

> You are working <full issue link> (lane <lane>) on branch `claude/<n>-<slug>` in <owner/repo>. Invoke
> `/shopify-app-kit:writing` before your first pull request, issue or comment. <this leg's steps, below>. Your work
> on this leg ends when <its end condition, below>; then stop and say in one line what you did and where it is.
> Open the pull request as a draft against the default branch, its body from `.github/pull_request_template.md`
> under the writing skill's caps, with `Closes #<n>` only when the issue's Done when is "merged to beta", else
> `Part of #<n>` (a batch: one `Closes #<n>` per issue). Do not run the review workflow, mark the pull request
> ready or merge it: the dispatcher does. If you delete or weaken a test, name it and say why in the body.

When the lane is raised mid-work, send the new lane's next leg with the same parts.

## Legs per lane

- trivial and standard: one leg: implement, push, open the draft. It ends when CI is green at the draft's head, or
  on a blocker the child names. You then review (standard) and report.
- complex: leg 1: post on the issue one comment with a check for each acceptance criterion, as the hermetic test
  that will prove it (no network, no real store, no wall clock); for code that decides from issue, pull request or
  comment text, a table of inputs and expected results. Push no code. It ends when the comment is posted. You agree
  the checks yourself in a reply on the issue, or send corrections for the child to repost. Take them to the
  maintainer, and wait for an answer, only when they change what a merchant or shopper sees. Leg 2, after your
  agreement: implement with each check as a test, push, open the draft; it ends when CI is green at its head.
- ui: leg 1: build the change on the local branch, push nothing, render it, and post on the issue one comment
  with pictures of every changed screen at 390 px and desktop width (commit the PNGs alone to branch
  `claude/<n>-<slug>-screens` and link them) and the exact strings, word for word. It ends when the comment is
  posted. You ask the maintainer for a yes: a comment on that issue whose first word is `yes`; then put its link in
  the issue's "Owner has seen it" field. Leg 2, after that link is in: push, open the draft; it ends when CI is green
  at its head. Pass the picture links to the review as `screenshots`.
- guarded: one leg: implement, push, open the draft; it ends when CI is green at its head. Review with lane guarded:
  the workflow adds the security reviewer and the independent pass only then. After it passes, start the cold
  session below. Send its evidenced Blocks-merge findings to the child as the one fix round, then run round 2 with
  them as `findings` and start a new cold session on the new head. When both pass at one head, ask the maintainer to
  type `ok <head sha>`; pr-check counts it only from a `review.approvers` login, and a new head needs a new one.

## The cold session (guarded)

`create_session` with the same `source_url`, no `outcome_branch`, `model` `opus`, and this prompt:

> Review <full pull request link> cold. You have not seen its plan or any other review. Read its diff, its linked
> issue and the repository's CLAUDE.md and `.claude/rules/`; assume the change is wrong and try to break it. Invoke
> `/shopify-app-kit:writing`, then post one comment on the pull request: each finding as "Blocks merge" or "Note"
> with its evidence, or "No findings". Change no file and push nothing. Your work ends when the comment is posted.

Archive it once its comment is read.

Sources: app-1 (a dispatcher's day of child sessions and reviews on a beta/main promotion model).
