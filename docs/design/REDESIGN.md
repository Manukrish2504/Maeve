# Maeve visual redesign — make it feel like the reference product

Owner request (2026-10-28): "like you see how smooth the chat bar, every input bar, everything is … like this smooth how the reference product is."
This is a **visual and motion** pass on the SwiftUI apps. It changes no protocol, no server and no app behaviour. Every action, accessibility label and state that exists today keeps working.

## Reference images (read them with the Read tool before writing code)

| File | What to take from it |
|---|---|
| a reference screenshot (not in this repo) | Mac light mode: narrow icon rail on the left, a "≡ Chats" capsule top-left, the avatar centred at the top with a name label under it, centred timestamp, light-blue owner bubble, light-grey Maeve bubble, the **approval card**, and the **floating capsule composer** ("+ Message 🎙"). |
| a reference screenshot (not in this repo) | iPhone: ≡ button top-left, avatar + name centred, grey Maeve bubble, the **checkout card** (title row with cart icon, subtitle, page preview, payment row, "Estimated total", Deny / Allow full-width capsules). |
| a reference screenshot (not in this repo) | Mac dark mode: sidebar (Search capsule, "Main chat" selected, "Side chats +"), solid accent owner bubble with white text, image grid in a Maeve bubble, a "9 messages ⌄" new-messages pill, the composer, and the **right status panel** (large avatar with edit badge, name, "● Connected", segmented icon tabs, "Today" activity rows with check icons, title, subtitle, time). |
| a reference screenshot (not in this repo) | Mac light: same sidebar in light mode, tinted owner bubbles, Maeve bubble **hover actions** (react, reply, copy, more), "Call" capsule top-right, status panel "Inbox" error state with Retry. |
| `refs/5-agents-app-mac-ios.png` | General polish target: generous whitespace, soft card shadows, capsule search field, round "+" and mic buttons in the composer, list rows with avatar, title, subtitle and time. |

Brand: Maeve, brand blue `#006BFD`, mascot = the white alpaca with sunglasses (never the the reference product blob). Product name is always **Maeve**.

## Design tokens (Theme/Tokens.swift)

Use semantic tokens everywhere. No raw colours in feature files.

| Token | Light | Dark |
|---|---|---|
| `surface` (window/chat background) | `#FFFFFF` | `#161618` |
| `surfaceRail` (icon rail + sidebar) | `#F6F6F7` | `#1C1C1E` |
| `surfaceRaised` (cards, composer, panels) | `#FFFFFF` | `#232325` |
| `fillMuted` (Maeve bubble, inner summary boxes, secondary buttons, selected rail item) | `#EFEFF1` | `#2C2C2F` |
| `ownerBubble` | brand at 14% over surface (`#DCE9FF`) | brand `#006BFD` solid |
| `ownerBubbleText` | `#0B1F3A` | white |
| `textPrimary` / `textSecondary` / `textTertiary` | `#111113` / `#6B6B70` / `#9A9AA0` | `#F2F2F4` / `#A1A1A6` / `#6E6E73` |
| `hairline` | black 6% | white 8% |
| `accent` | brand `#006BFD` | `#3D8BFF` |
| `success` (Connected dot) | `#22A845` | `#30D158` |
| `danger` (error text) | `#C2334D` | `#FF6B81` |

Shadows: `softShadow` = black 8% (dark: black 40%), radius 18, y 6. Cards and the composer use it; bubbles do not.
Radii: bubbles 20 (single-line bubbles are full capsules), cards 20, inner boxes 12, buttons capsule, composer capsule (min height 48).
Spacing: 4/8/12/16/24 grid. Message column max width 720 on Mac, centred.
Type: SF Pro. Body 15 pt on Mac, 17 pt on iOS. Card titles 14/15 semibold. Timestamps 12 secondary, centred.

## Motion (Theme/Motion.swift) — translated from the owner's React references

- **Springs**: `snappy` = `.spring(response: 0.32, dampingFraction: 0.86)` for sends, presses and toggles. `gentle` = `.easeOut(duration: 0.2)` for appear and disappear.
- **Message appear**: new rows fade in and rise 8 pt over 0.2 s easeOut. Never animate rows that were already on screen or that came from history or replay.
- **Streaming text**: words fade in (opacity 0→1, 0.15 s easeOut) as deltas arrive. Words already shown never re-animate. A stagger of about 0.04 s per word only applies to words that arrived in the same delta.
- **Thinking indicator (`ReasoningText`)**:
  - A small loader followed by a phrase with a shimmer: a gradient sweep (secondary 40% → primary 50% → secondary 60%) over 2.2 s, linear, repeating.
  - The phrase cycles every 1.8 s through "Thinking", "Reading the context", "Connecting the details", "Forming a response". When the server sends an `activity.line`, show that instead.
  - The change is a per-character cascade: each character rises from +100% to 0 with the snappy spring, staggered 0.025 s; the outgoing phrase exits upward over 0.14 s.
  - The width is reserved for the longest phrase so nothing jumps.
  - Reduce Motion: a plain cross-fade, no shimmer.
- **Composer**:
  - The trailing button morphs (snappy, matched geometry): mic when empty, a filled brand-circle arrow-up once there is text, and a stop square while Maeve works.
  - The capsule grows smoothly with multi-line text, up to 6 lines.
  - Focus shows a soft accent ring at 30% opacity, 3 pt.
- **Pill tabs** (iOS bottom bar, the status-panel segments): a capsule track in `fillMuted` and an active segment on `surfaceRaised` with the soft shadow that slides between items via matched geometry. The active item's label expands from width 0 with opacity over 0.2 s easeInOut; inactive items are icon-only.
- **Voice waveform** (call mode, dictation): about 64 thin rounded bars. While recording, scaleY oscillates 0.55↔1 over 1.1 s easeInOut, forever, with a 0.015 s delay per bar. When idle they rest at 0.3.
- **Buttons**: scale to 0.97 on press with snappy. Hover on Mac lightens the background.
- **New-messages pill**: a brand capsule "N messages ⌄" slides up from behind the composer when the owner has scrolled up and new rows arrive. Tapping it scrolls to the bottom.
- Respect `accessibilityReduceMotion` everywhere.

## Layout

### Mac
- **Icon rail**, 64 pt wide, `surfaceRail`.
  - Icons only (22 pt, SF Symbols): Chat `bubble.left`, Search `magnifyingglass` (opens the ⌘K palette), Library `books.vertical`, Ideas `lightbulb`, Goals `checkmark.square`, Activity `square.grid.2x2`.
  - Settings `line.3.horizontal` is pinned at the bottom.
  - The selected item gets a 40 pt circle in `fillMuted`. Each item has a hover tooltip.
- **Chats sidebar**, 260 pt, toggled by a "≡ Chats" capsule button at the chat's top-left. Its state is remembered.
  - A Search capsule field, then "Main chat" (a selected row is rounded 12 in `fillMuted`), then a "Side chats" header with a "+" button and plain rows.
  - Every existing thread action (rename, pin, archive, delete, unread) stays.
- **Chat header**: floating, with no bar background (content scrolls under a soft fade).
  - Centred: the mascot avatar (36 pt circle crop of the current state's still) with a small capsule name label "Maeve" under it.
  - Clicking it toggles the status panel. The activity line or `ReasoningText` shows under the label while Maeve works.
  - Top-right: a "Call" capsule.
- **Status panel** (right, 320 pt, slides in, closable ×). This replaces the mascot sheet on Mac.
  - A large avatar (110 pt circle) with an edit-pencil badge that opens Identity & Avatar, the agent name as a title, and "● Connected" (or "Reconnecting…" / "Offline") with a status dot.
  - Pill-segment icon tabs: Activity `list.bullet`, Approvals `checkmark.shield`, Upcoming `clock`, Identity `touchid`.
  - The content is the existing Activity sections restyled: "Today" header; rows show a check-circle icon in a rounded square, a semibold title, a secondary subtitle and a tertiary time.
  - Error states use `danger` text with a "Retry" capsule.
- The Goals, Ideas, Library, Activity and Settings tabs use the same tokens: `surface` background, raised cards with soft shadow, capsule buttons, and no heavy grouped-list chrome.

### iPhone
- **Top bar**: a round ≡ button at the top-left opens the chats list with Settings at the bottom; the avatar and name sit centred and tapping them opens the status panel as a sheet; a round search button sits at the top-right.
- **Bottom navigation**: a floating pill tab bar (see Motion → Pill tabs) with Chat, Library, Ideas, Goals and Activity. Settings is reached from the ≡ menu.
- Same bubbles, composer, cards and motion as the Mac.

## Components to build once (Theme/Components.swift), then reuse

`ReasoningText`, `StreamingText` (word fade), `ComposerCapsule` shell (leading +, field, trailing morphing button), `PillTabs<T>`, `CapsuleButtonStyle(.primary | .secondary | .destructive)`, `SoftCard` modifier, `InnerBox` modifier, `IconRail`, `AvatarBadge` (circle avatar, optional status dot and edit badge), `NewMessagesPill`, `WaveformBars`, `HoverActions` (Mac: react / reply / copy / more on hover; iOS: the existing context menu).

## Cards (restyle only, same data and actions)

- **Approval**:
  - A raised card in the composer's width, radius 20, soft shadow.
  - Header: a kind icon plus the bold title "Allow Maeve to <action>?".
  - An `InnerBox` "Task summary" disclosure with a chevron that expands the details.
  - A capsule button row: **Allow** (primary), **Always allow** (secondary, shown only when an `offer` exists, with the label from the offer), **Deny** (secondary). Deny with a note stays available from the Deny button's menu or long-press.
- **Checkout**: as in ref 2.
  - The cart icon with "Checkout · Maeve wants to place an order at <merchant>", a secondary subtitle, a preview image when available, a payment row, and an "Estimated total" row with the amount right-aligned.
  - Full-width Deny (secondary) and Allow (primary) capsules.
- **Products**: image-forward tiles at radius 16 with price in semibold and the merchant secondary, and capsule Buy / Add to cart buttons.
- **Other cards** (artifact, browser task, goal update, notification, status, options, idea reply, needs input) get the same `SoftCard` chrome and `CapsuleButtonStyle`.

## Rules for implementers

- Visual only: do not change models, the network layer, AppModel semantics or server code. Small additive AppModel UI state is allowed, for example `isStatusPanelOpen`.
- Build both targets with `MAEVE_DERIVED_DATA=<your own dir> scripts/build-apps.sh all` and get zero errors.
- Screenshot your screens. The dev shortcuts are in `docs/STATUS`/README: env or UserDefaults `MAEVE_SERVER_URL`, `MAEVE_TOKEN`, `MAEVE_TLS_SPKI`, `MAEVE_ARTIFACT_PORT`, `MAEVE_TAB`, `MAEVE_NO_PROMPTS`. Compare them side by side with the refs and iterate until they match the feel.
- Light and dark mode both have to look right.
