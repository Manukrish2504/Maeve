---
name: artifact-design
description: Make an HTML artifact (page, dashboard, report, tracker, itinerary) look designed, not default. Load before writing any index.html under ~/Maeve/artifacts.
starter: Redesign this artifact so it looks great: …
---

# Artifact design

Every HTML artifact is something the owner looks at and uses. It should look like a product someone designed, not a document with a stylesheet.

## Before writing

1. Decide the ONE thing the page is for and put it first: the number, the answer, the next action. Everything else is below it.
2. Pick a direction that fits the subject and commit to it: editorial (big serif headlines, wide margins), dashboard (tiles, dense numbers), playful (colour, rounded shapes), technical (mono accents, grid). Do not default to the same look every time.
3. Pick one accent colour that suits the subject. Neutrals carry the rest. Never the purple-gradient-on-white look.

## Rules

- **One self-contained file.** Inline CSS and JS in `index.html`. No CDNs, no web fonts, no external images: the page must work offline. Fonts: system stacks (`-apple-system`, `ui-serif`, `ui-rounded`, `ui-monospace`) used with intent.
- **Light and dark.** `color-scheme: light dark`, colours as CSS variables, a `prefers-color-scheme: dark` block. Check both.
- **Phone and Mac.** Fluid from 360 px to 1200 px: CSS grid with `auto-fit`/`minmax`, `clamp()` type, no fixed widths, no horizontal scroll.
- **Type hierarchy.** A large tight headline (28–44 px, negative letter-spacing), small uppercase muted section labels, 15–16 px body, `tabular-nums` for numbers. Two weights are enough.
- **Surfaces.** A tinted page background with cards on it (radius 16–24 px, hairline border, very soft shadow). Generous padding; whitespace is the main tool.
- **Numbers are visual.** Stat tiles with the number big and the label small. Comparisons as bars, progress as rings or bars, time as a timeline, status as coloured pills. Draw charts with CSS or inline SVG; a table is the last resort and then gets tidy rows, not grid lines.
- **Long content folds.** `<details>` cards, tabs or anchors, so the first screen is the summary.
- **Make it usable.** If the owner will act on it: filters, sort, search, checkboxes that persist in `localStorage`, copy buttons, links that open the real thing. Hover and focus states on everything clickable.
- **Motion, lightly.** 150–250 ms transitions on hover/open; one entrance animation at most; respect `prefers-reduced-motion`.
- **Real content.** No lorem ipsum, no placeholder images, no emoji as icons (inline SVG instead). Short labels, the owner's words.

## Updating, not multiplying

One artifact per ongoing thing. A tracker, a daily or weekly review, a dashboard: keep the same `<id>` and rewrite it (history goes inside the page, newest first). Make a new artifact only for a new subject.

## Before publishing

Open the page in the browser tool at a phone width and a desktop width, in light and dark, and fix what looks off: overflow, cramped text, weak contrast, an empty first screen.
