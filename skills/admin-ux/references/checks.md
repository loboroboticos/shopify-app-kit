# Admin UX checks

Each check is a yes/no on a 390 px and a desktop screenshot, or on the page DOM; yes passes, no is a finding that names the requirement. Source for all: Built for Shopify requirements, section 4 (Design).

### 4.1.1 Familiar look
Check: Does the main content sit in card-like containers, with Polaris-coloured buttons, a sans-serif body font and the admin's light background and spacing?
Quote: "The majority of content does not reside in card-like containers where the container looks similar to the Shopify admin cards."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.1.1 or changes its rejection reasons.

### 4.1.1 Back button
Check: Does every sub-page show a back button to its parent page?
Quote: "A sub-page of an app does not offer a back button to the parent page."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops this reason from 4.1.1.

### 4.1.1 Contrast
Check: Does all text meet WCAG 2.1 AA contrast (4.5:1 body, 3:1 large) against its background?
Quote: "An app's text does not meet basic WCAG 2.1 AA contrast requirements."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops this reason from 4.1.1 or names a different WCAG level.

### 4.1.2 No sideways scroll
Check: At 390 px, does the whole page fit the width with no horizontal scrollbar (DOM: document scrollWidth is at most 390)?
Quote: "On a mobile device, an entire page requires horizontal scrolling."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: the page renumbers or drops 4.1.2.

### 4.1.2 Content reachable
Check: At 390 px, is every piece of content visible, or behind a control that expands it, or inside a container that scrolls?
Quote: "On a mobile device, some content is entirely inaccessible."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops this reason from 4.1.2.

### 4.1.2 Columns stack
Check: At 390 px, do the columns of a desktop multi-column layout stack into one?
Quote: "remains as a two-column layout on a mobile device rather than the two columns stacking."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops this reason from 4.1.2.

### 4.1.3 App name
Check: At desktop width with the admin menu pinned, is the app name shown in full, with no ellipsis?
Quote: "the app name is truncated with ellipsis in the Shopify navigation menu."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.1.3.

### 4.1.4 Nav menu
Check: Is the app's primary navigation in the admin's own menu, with the parent item highlighted on a sub-page, and no emoji in it?
Quote: "An app has its own navigation menu instead of using the Shopify admin navigation menu."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.1.4 or its sub-page and emoji reasons.

### 4.1.5 Save bar
Check: On a form with unsaved changes, does the contextual save bar show Save and Discard, with no second save button on the form?
Quote: "A form does not integrate with the CSB when it would be reasonable to do so."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.1.5.

### 4.1.6 Modal actions
Check: In each modal, are the title in the heading and the buttons in the primary and secondary action slots, not in the body?
Quote: "the primary and/or secondary modal action buttons appear somewhere other than within the component slots."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.1.6 or changes the slot names.

### 4.2.1 Clear copy
Check: Are all headings, nav items and button labels spelled correctly and clear alone (a field named for a unit says which unit)?
Quote: "Phrases, headings, labels or calls to action that are difficult to understand and/or lack sufficient context."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.2.1.

### 4.2.2 Onboarding
Check: If the screen is onboarding, is it concise, in view, free of a required install of another app, and removable once complete?
Quote: "After onboarding has been completed, there is no mechanism to remove UI related to onboarding."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.2.2 or its reasons.

### 4.2.3 Homepage status
Check: Does the homepage show whether the app is set up and working, and a metric or status beyond static text?
Quote: "After dismissing any and all dismissible elements, an app's homepage only contains static content."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.2.3.

### 4.2.4 Error messages
Check: Is every error red, written with what to do next, shown next to its field, and not auto-dismissing or shown before the merchant acts?
Quote: "A field is highlighted in red but does not have a corresponding error message."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.2.4 or its reasons.

### 4.2.5 One dominant action
Check: Does each group of related actions have exactly one visually dominant button, and is it the most logical next action?
Quote: "In a button group with related actions, all buttons are presented with the same visual treatment."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: the page renumbers or drops 4.2.5.

### 4.2.6 Live preview
Check: If the screen customises something visual, is a live preview visible beside the editor at desktop width, with no toggle or scroll?
Quote: "On a desktop device, a merchant cannot simultaneously view editor controls and the corresponding preview."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.2.6.

### 4.3.1 No promised outcome
Check: Is the copy free of a stated merchant outcome (a percentage gain, doubled revenue)?
Quote: "An app includes language that states a merchant outcome."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.1.

### 4.3.2 No pressure
Check: Is the screen free of countdown timers, guilt-or-shame button labels and rewards for a 5-star review?
Quote: "An app features calls to action that could reasonably make a merchant feel guilt or shame."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.2.

### 4.3.3 No distraction
Check: Is the screen free of a modal or popover opening on load or a timer, attention animation, and red used for anything but an error or a destructive action?
Quote: "Red is used for a purpose unrelated to error messaging or a destructive action."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.3.

### 4.3.4 Not overwhelming
Check: Is the screen free of one large ungrouped form, two banners close together, and multi-paragraph copy?
Quote: "Two or more banners appear in close proximity to one another."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.4.

### 4.3.5 Not Shopify
Check: Is the app icon, and any AI feature's icon or colour, clearly not Shopify's logo, Sidekick icon or magic purple?
Quote: "An app uses the Shopify Sidekick icon and/or a color similar to Shopify's magic purple color to denote an AI related feature."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.5.

### 4.3.6 Dismissible promo
Check: Does every promotional element have a dismiss control, and stay gone after it is used?
Quote: "Promotional content is not dismissible."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.6.

### 4.3.7 Gated features
Check: Is a plan-gated feature both disabled in look and in function, labelled with its tier, and a Plus-only feature hidden from non-Plus stores?
Quote: "A plan-gated feature is interactive and appears visually enabled."
Source: https://shopify.dev/docs/apps/launch/built-for-shopify/requirements, read 2026-12-06
Reopen if: drops 4.3.7 or its reasons.
