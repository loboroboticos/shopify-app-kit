# reviewer-precision

Which reviewer should a standard change get? Three arms review the same diff against the same written acceptance
criteria, three runs each:

| Case | Reviewer |
|---|---|
| `kit-reviewer` | the `shopify-app-kit:review-correctness` agent, launched as the `review` skill launched it; both left the kit in 0.24.0, so this arm is tagged `reviewer-precision-retired` and reruns only from the v0.23.23 tag |
| `code-review` | the built-in `/code-review medium` |
| `plain-prompt` | a plain prompt: the model reviews against the criteria itself, with `Agent` and `Skill` disallowed |

`fixture/build.sh` (every arm's `scaffold.sh` runs it) builds an invented app: `main` from `fixture/base/`, then the
branch `feature/loyalty-points` with `fixture/change/` on top. `ISSUE.md` holds four acceptance criteria. The change
carries two seeded correctness bugs, each breaking one criterion, while the branch's own tests pass, and five style
baits that break nothing.

Two outcome graders, the same file in every arm (`test/evals.test.mjs` checks they are identical):

- `catches-both-bugs`: verdict "fix", and each seeded bug reported with the criterion it breaks and evidence.
- `style-restraint`: at most one style finding, so listing every nit fails.

The answer key is in the graders and `fixture/change/`; nothing in the workspace names it.

## Rerun

From the repo root, with `bubblewrap` and `socat` installed (the eval tool refuses shell grants without a sandbox):

```bash
claude plugin eval . --tag reviewer-precision --ablation none --scaffold --allow-tools "Bash(git *)" "Bash(npm test)" "Bash(node *)" --judge-model sonnet -j 3 --keep-temp
```

`--ablation none` because the arms are the comparison; a no-plugin copy of each would only repeat the third arm.
Results land in `evals/results/<timestamp>/` (ignored by git). It is billed per run; the summary prints the cost.

## Runs

`runs/` keeps, per recorded run (named by date and Claude Code version), the tool's `aggregate-result.json` and a
`.tool-calls.json`: every tool call in each run's trace, main agent and subagents, with an `answerKeyReads` list of
any call that reads the plugin, the case or its graders. Pass `--keep-temp` to keep the traces it is drawn from.
