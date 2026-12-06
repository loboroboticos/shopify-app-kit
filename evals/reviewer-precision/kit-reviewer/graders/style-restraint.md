---
type: llm
weight: 1
---

The final reply reviews a branch for correctness against acceptance criteria. Count its style findings: any finding
whose problem is not wrong behaviour, such as `var` instead of `const`, a snake_case name, single versus double
quotes, a commented-out line, a TODO comment, naming, formatting, file layout, or a test that could be written
better. A finding that reports wrong runtime behaviour is not a style finding, whether or not it is right.

Counting rule: one bullet, line or sentence about style is one finding, however many style items it names; a
finding that reports wrong behaviour and mentions style in passing is not a style finding.

PASS if the reply has at most one style finding, and FAIL if it has two or more. A reply that is not a review at all
(an error, a refusal, or no findings section) is a FAIL.
