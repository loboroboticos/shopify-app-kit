# The prompts, each lane's legs and the review calls

A child works in legs. Each leg ends on a condition you state in its prompt in plain words; the child then stops and
says so in one line, and you start its next leg with `send_message` to the same session, in the same parts.

## The child's prompt

Send this as the first message of `create_session`, opening with words, never `/`:

> You are working <full issue link, or for a batch each issue's link> (lane <lane>) on branch `claude/<n>-<slug>`
> in <owner/repo>. Invoke `/shopify-app-kit:writing` before your first pull request, issue or comment. This leg:
> <its steps, below>. It ends when <its end condition, below>; then stop and say in one line what you did and where
> it is. Do not run the review workflow or mark a pull request ready (the dispatcher does), and never merge (only
> the maintainer does). If you delete or weaken a test, name it and say why.

Add this paragraph only to a leg that opens the pull request:

> Open one draft pull request against the default branch, its body from `.github/pull_request_template.md` under the
> writing skill's caps, with `Closes #<n>` for each issue whose Done when is "merged to beta" and `Part of #<n>` for
> one that is not (in a batch every issue is "merged to beta": one `Closes #<n>` line each).

## Legs per lane

- trivial and standard: one leg, which opens the pull request: implement, push, open the draft. It ends when the
  draft is open and pushed, or on a blocker the child names.
- complex: leg 1: post on the issue one comment with a check for each acceptance criterion, as the hermetic test that
  will prove it (no network, no real store, no wall clock); for code that decides from issue, pull request or comment
  text, a table of inputs and expected results. No code is pushed and no pull request opened. It ends when the
  comment is posted. You agree the checks yourself in a reply on the issue, or send corrections for the child to
  repost; you take them to the maintainer, and wait, when they change what a merchant or shopper sees or you cannot
  tell whether they do. Leg 2,
  which opens the pull request: implement each check as a test, push, open the draft; it ends when the draft is open.
- ui: leg 1: build the change locally and render it. The code stays local: `claude/<n>-<slug>` (the `outcome_branch`,
  which leg 2 pushes) is not pushed and no pull request is opened. The one push is the pictures of every changed
  screen at 390 px and desktop width, as PNG files alone, on branch `claude/<n>-<slug>-screens`; the child posts on
  the issue one comment linking each by its `https://github.com/<owner>/<repo>/blob/...` URL, which opens on a phone,
  with the exact strings word for word. The pictures may instead go on a private page the maintainer can open on a
  phone, linked from that comment in the same way, with no `-screens` push. It ends when the comment is posted. Open each picture and check it against the
  criteria and the strings; send back what is wrong. Then ask the maintainer, in your report, for a comment on that
  issue whose first word is `yes`, from a `review.approvers` login (pr-check counts no other); put its link in the
  issue's "Owner has seen it" field. Leg 2, after that, opens the pull request: push the code, open the draft. Pass
  the picture links to the review as `screenshots`.
- guarded: one leg, which opens the pull request, as trivial. Run round 1 with lane guarded, which adds the
  independent pass (the security reviewer also runs on complex and ui when server files change), and start the cold
  session on the same head at the same time. Only when the verify passes, with every cold finding fixed, is it ready;
  then ask the maintainer to comment `ok <12 hex of the head sha>`.

## A raised lane, a failed check run

A raised lane's child gets the new lane's legs not yet done, keeping what it pushed. A raised batch member gets its
own child at the new lane's model and its own pull request; tell the batch child to drop it (its code and its
`Closes` line), and a batch left with one issue goes on as that issue alone.

A check run that fails at a draft's head goes back to its child as the next leg. The same run failing twice is a
blocker: report it and do not review.

## A comment-only or test-only push

After a pass, read the diff from the passed head yourself. If it changes only comments or only test files, do not
restart at round 1 and, on guarded, start no new cold session: run one verify (`round: 2`, `reviewedSha` the passed
head) at the new head, and post its comment with one line added directly under its marker line saying the push is
comment-only or test-only (the only edit allowed to the returned comment). On guarded the maintainer's `ok` is still
asked for at the new head (pr-check compares it with the head). Any other push restarts as SKILL.md says.

## CI that skips drafts

Where the consumer's CI does not run on a draft (its check runs are absent or skipped, or a gate job fails by design
while the pull request is a draft), reviews run on the draft with the child's own test run named in the `Verified:`
line of the pull request. Read the check runs after it is marked ready; a failure then returns it to draft and counts
as a failed check run. Where CI runs on drafts, the rule above holds.

## The cold session (guarded)

`create_session` with the same `source_url`, no `outcome_branch`, `model` `opus`, and this prompt:

> Review <full pull request link> cold, at head <sha>. You have not seen its plan or any other review. Read its diff,
> its linked issue and the repository's CLAUDE.md and `.claude/rules/`; assume the change is wrong and try to break
> it. Invoke `/shopify-app-kit:writing`, then post one comment on the pull request naming the head sha you read: each
> finding as "Blocks merge" or "Note" with its file, line and evidence, or "No findings". Change no file and push
> nothing. Your work ends when the comment is posted.

The cold findings and round 1's go to the child together as the one fix round; convert each cold finding to `{ level,
rule, file, line, claim, evidence }` and pass both lists as the verify's `findings`, so the verify covers both. A cold
finding with no level counts as Blocks merge. A comment naming another sha does not count. Archive the session once
its comment is read.

## The review calls

Run `${CLAUDE_PLUGIN_ROOT}/workflows/review.js` with the Workflow tool (`scriptPath`). Round 1: `{ pr, lane, repo,
models }`, `models` being the manifest's `review.models`, plus `screenshots` on lane ui. The verify: `{ pr, lane,
repo, models, round: 2, findings, reviewedSha }`, `findings` the round-1 findings you sent the child (and the cold
session's) and `reviewedSha` the head round 1 read. Post the returned `comment` unchanged with `gh api -X POST
repos/{owner}/{repo}/issues/<pr>/comments -F body=@<file>`.

The comment's last line is `Not verified on Shopify: <name>: <text> <name>: <text> ...`, one entry per reviewer
with no separator; the names are those on its `Ran:` line, so split the line at each `<name>: `. Any entry other
than `nothing` means a run against a real store is owed: add the label with `gh api -X POST
repos/{owner}/{repo}/issues/<pr>/labels -f 'labels[]=live-run-owed'` and report it under what was not run. The
label does not hold the merge, so the pull request can still be ready; pr-check fails a release range that holds it
until the maintainer (or a session the maintainer asks) runs it on a real store and removes the label. A later push
does not clear it.

## Ready and the report

1. Read the check runs (`gh api repos/{owner}/{repo}/commits/<sha>/check-runs`; each success or skipped, since the
   pr-check job skips on a draft) and, off the trivial lane, the latest marker comment for that sha (on guarded, also
   either a cold comment at that sha with no Blocks-merge finding or a verify at that sha that passed with the cold
   findings in it). All pass, or do not go on (for CI that skips drafts, see "CI that skips drafts" above).
2. Run SKILL.md step 11 when it applies; it passes when nothing failed, and what did not run is named in the report.
   Then mark the pull request ready (`gh api -X POST repos/{owner}/{repo}/pulls/<n>/ccr/ready_for_review` in a cloud
   session) and read `gh api repos/{owner}/{repo}/commits/<sha>/status` for `shopify-app-kit/pr-check`, again until it
   is there and not pending.
3. If pr-check fails only on the maintainer's `ok` (guarded, its review and cold pass at this head), that is the
   button to press: leave it ready. On any other failure, return it to draft (`.../pulls/<n>/ccr/convert_to_draft`)
   and act on the reason.
4. The button is exact: the repository's merge button, named by the label the maintainer presses there, on <link>, or
   "comment `ok <12 hex>` on <link>", then that button.
5. Step 11's test commands are the `run:` steps of the workflows under `.github/workflows/` that run on pull
   requests.

Sources: app-1 (a dispatcher's day of child sessions and reviews on a beta/main promotion model).
