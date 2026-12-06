---
name: admin-ux
description: Check an embedded Shopify admin screen against the Built for Shopify design requirements 4.1 to 4.3 from a 390 px and a desktop screenshot, each check a yes or no with its source. Use when building or reviewing an admin screen, a form, a modal, a banner, an empty or error state, or when a review asks whether a screen meets Shopify's design review.
allowed-tools: Read, Grep, Glob
---

# Admin UX checks

A screen either meets Shopify's design review or it does not, and a screenshot answers most of it. This skill holds
the checks; `references/checks.md` is the one place they live. Each check is a yes or no, yes passes, and carries
its requirement number, the quote, the URL, the date it was read and a `Reopen if:` line.

## Use

1. Capture the screen at 390 px wide and at desktop width, in every state it has: default, empty, loading, error,
   each modal or banner it can open, and a form with unsaved changes. The desktop capture is taken with the admin menu
   pinned and includes the admin frame (menu, app name and icon), which 4.1.3, 4.1.4 and 4.3.5 read. A state you did not capture is "not verified".
2. Read `${CLAUDE_SKILL_DIR}/references/checks.md` and answer every check per screen: yes, no or n/a (the screen has no
   such element). Where a screenshot cannot show it, read the DOM or the code and say which. The list at the end
   of that file holds what no still shows; report those parts as not verified.
3. Report each "no" as the requirement number, the check, and the evidence at that width. A check that joins
   several things is "no" when any part fails; name the failing part.
4. The two checks that fail most often: no horizontal scroll at 390 px (4.1.2) and one visually dominant action
   per group of related actions (4.2.5). Check them first, on every state.

## Boundaries

- The checks are Shopify's published criteria; a finding cites a requirement, never a taste.
- A check whose source page changed is stale: re-read the page, update the quote and the date, or drop the check.
- This skill takes no screenshots. `agents/ux-reviewer.md` reads them; a screenshot harness is not part of the kit.

Checks: [references/checks.md](references/checks.md).
