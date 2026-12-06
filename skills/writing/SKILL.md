---
name: writing
description: Write the text a maintainer reads on a phone: a pull request, issue, comment, commit message or reference doc in a Shopify app repo. Use when about to write the first PR, issue or comment of a session, or when asked to write up, summarise or report a change, a finding or a decision.
allowed-tools: Read, Grep, Glob
---

# shopify-app-kit writing

The reader is the maintainer on a phone, deciding what to do next. The shapes live in the templates, not here:
`.github/pull_request_template.md` (and `PULL_REQUEST_TEMPLATE/release.md`), `.github/ISSUE_TEMPLATE/work-item.yml`
and `.github/commit-template.txt`. Fill them in; never restate them. `pr-check` enforces the limits below on a PR
(`hooks/pr-check.mjs`); this skill is how to meet them well.

## Rules

1. **Conclusion first.** The first sentence is the outcome or the answer; reasons follow.
2. **Say who it changes.** What is different for a merchant, a shopper or the maintainer, not which files moved.
3. **Plain sentences.** No bold, no headings inside a comment, no praise, no "successfully".
4. **Do not restate the diff or paste logs.** Link the file, line or run; quote only the line that decides.
5. **Say what was not run** and why, in the `Not run:` line; "nothing owed" only when true.
6. **Exact numbers and UTC dates** (`2026-12-06`, `412 ms`, `3 of 8`); never "recently", "a few" or "soon".
7. **A platform fact carries five parts:** the claim, a quote from the source, its URL, the UTC date you read it,
   and `Reopen if:` the condition that makes it stale.
8. **One question per comment**, with your recommendation and the default that applies if nobody answers.
9. **One current place per fact.** Update the doc that owns it; do not add a second copy or a dated note.
10. **Mark a relayed decision** ("relayed from <full link>, not decided here") so nobody reads it as first-hand.
11. **Closing keywords** (`Closes #n`) only when merging closes the issue, which means "merged to beta" as its
    done-when. A PR carries one `Closes #n` or `Part of #n`; `Refs #n` is for commit messages only. A batch closes
    two to five trivial or standard issues, one `Closes #n` line each, no `Part of`, no guarded or ui path.
12. **Caps:** PR body 200 words, release PR body 500 words, every title 70 characters, stating the outcome.
13. **Reference docs carry no dates, incidents or "now"**; history belongs in `CHANGELOG.md` and `git log`.

## Links

Every pull request, issue, commit or workflow run you name in a message, comment or description for the maintainer
is a full link (`https://github.com/<owner>/<repo>/pull/12`), never a bare `#12` or run number: he reads on a
phone and must reach any PR he is asked to act on in one tap. The one exception is the issue line the templates
define (`Closes #n`, `Part of #n`, `Refs #n`): the `#n` form is allowed there (`pr-check` also accepts a full
issue link); link the issue again in the text.

## Before you post

Read the first sentence alone: would the maintainer know what to do from it? Count the words and the title.
Check every PR, issue or run named is a link. Cut anything the diff or the log already says.
