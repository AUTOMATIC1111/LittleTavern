# Style

Core UI and extension chrome follow these rules; extension-declared labels and themed content skins do not.

## Radii
Use `--radius-xs` for tiny marks, `--radius-sm` for small chips, `--radius-control` for buttons, `--radius` for inputs and rows, `--radius-lg` for cards and panels, `--radius-pill` for pills. No literal px radii; only `0` and `50%` may be literal.

## Colors
Palette lives in `base.css`. Colors used at several alphas get an `*-rgb` triple; their solid and alpha tokens derive from it. Components use those tokens or `rgba(var(--x-rgb), a)`.

- A theme overrides `*-rgb`; literal tokens such as `--bg-elevated`, `--accent-strong`, and `--surface-active` need their own override.
- No literal palette colors in component CSS. Neutral black and white values for shadows, borders, masks, overlays, and overlay text, literal toast and diff values in `base.css`, and stored defaults such as text styles may stay literal.

## Labels
Sentence case: first word capital, rest lowercase; keep acronyms and proper names. Settings, tabs, headings, buttons, hints. A pinned setting uses its row's label.

## Disabled
- `--dim-control` (0.4): buttons, icon buttons, tabs, segmented controls.
- `--dim-row` (0.55): rows, cards, unavailable entries, toggled-off blocks.
- `--dim-text` (0.7): disabled and read-only inputs.
- `--dim-content` (0.88): read-only prose.

Drag, resting, and hover-reveal opacities are separate. The delay in `--disabled-dim-delay` applies only while `body.busy`; never to a control disabled for its own reason.

## Revert and Apply
Always visible, disabled when clean. Order: Revert then Apply; Apply is the last control at the page edge. Use `.editor-actions` sizing with `.btn-ghost` Revert and `.btn-primary` Apply. A new settings-style header uses `.settings-head`; Context builder and Text templates put the pair at the right end of their toolbar.

## Empty states
`<empty-state icon="...">` for a surface with no content. Put one instruction line in `<template #hint>` and add the `compact` attribute in small panels. Text only; add an action only when the empty state is the only place to perform it. Loading and errors are not empty states.

## Destructive actions
Irreversible: `window.confirm` naming the consequence (or custom dialog). Recoverable: trash or archive with neutral styling. In-chat message and swipe deletion relies on chat undo and does not confirm.

## Cancel
Dismiss is `.btn-ghost`, `.btn-sm` in dialog footers. Stopping a run keeps its stop styling, usually `.btn-danger` or `.composer-button.stop`.
