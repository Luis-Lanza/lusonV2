# Luson visual system
Synced on 2026-12-22 from **the single design source** `apps/web/src/style.css` (1 339 lines), as reported by `gentle_design list`. Read-only: no project source was modified. This is not a proposed starter: every value below exists in the source.
The previous 2026-12-19 file documented a 32-stylesheet scan. This sync returns to the source list the project reports: only `apps/web/src/style.css`. Values that live only in other stylesheets are no longer part of this system, and every token table below is derived from `apps/web/src/style.css` alone. Typography was checked against `apps/web/src/main.tsx` and `apps/web/package.json` for the local Inter imports and version.

## Sources read
| File | Lines | What it carries |
|---|---:|---|
| `apps/web/src/style.css` | 1339 | `:root` tokens, base controls, login, shell (sidebar, top bar, main), filters and dense tables, pager, stock kind steps, product/variant cards, transfer creation, review, pending, detail, decision and restitution surfaces, count corrections, purchases, metrics workspace, cash workspace, adjustment kinds and cash-motives administration |

No Tailwind `@theme` block, no `tailwind.config.*`, no token file and no component-library folder exist in the current design source: `apps/web/src/style.css` only does `@import "tailwindcss"` and then writes plain CSS. The six custom properties below are the whole declared token layer. Font evidence: `apps/web/src/main.tsx` imports `@fontsource/inter/400.css`, `500.css`, `600.css` and `700.css`; `apps/web/package.json` pins `@fontsource/inter` `5.3.0`. `apps/web/src/style.css` declares the family `Inter, sans-serif`.

## Design system sync — 2026-12-22
Measured by extracting every `#hex`, `rgb()`, font declaration, `border-radius`, `box-shadow`, `letter-spacing`, declared `--property`, `@media`, `@container`, spacing length and motion declaration from `apps/web/src/style.css`, then comparing the sets against the 2026-12-19 tables.

| Group | 2026-12-19 (32 stylesheets) | 2026-12-22 (`style.css`) | Delta |
| --- | --- | --- | --- |
| Sources | 32 files, 14 468 lines | 1 file, 1 339 lines | One reported design source; the 32-file scan is retired |
| Colors | 64 representations | 37 representations (33 hex + `white` + `transparent` + 2 `rgb()`) | 27 representations removed because they are not in `style.css` |
| Custom properties | 8 declared | 6 declared | `--closing-sticky-top` and `--closing-bar-room` are not in the current source |
| Type sizes | 19 + `inherit` | 16 numeric, no `inherit` size | Removed `10.5px`, `14.5px`, `19px` and the `inherit` size row |
| Weights | 4 | 4 | unchanged: `400`, `500`, `600`, `700` |
| Font families | 2 | 1 (+ one `inherit` declaration) | `Inter, sans-serif` only; no monospace stack is declared in `style.css` |
| Radii | 10 simple + 7 directional forms | 8 simple | Removed `2px`, `20px` and every directional corner form |
| Spacing scale / distinct positive lengths | 21 steps / 37 positive lengths | 21 steps / 32 positive lengths | Scale unchanged; one-offs reduced to 11, 26, 34, 36, 42, 44, 54, 80, 96, 112, 240 and `-1px` |
| Shadows | 17 values + `none` | 5 values + `none` | 12 values removed; 5 remain in `style.css` |
| Letter spacing | 13 | 8 | Removed `-.01em`, `.02em`, `.05em`, `normal` and `inherit` |
| Breakpoints | 14 max-width + 3 min-width + hover/reduced-motion guards | 6 distinct max-width + 1 min-width + 1 container query | Values: max `1150`, `1100`, `1050`, `820`, `767`, `600`; min `601`; container min `620` |
| Motion | separate `## Motion` section with transitions and keyframes | separate `## Motion` section with 0 declarations | `style.css` declares no transition, animation, keyframe or reduced-motion query |
| Undeclared `var(--ink)` | reported in 3 other stylesheets | 0 in the current source | All six `var()` references resolve to declared tokens |

`apps/web/src/style.css` changed after the 2026-12-19 sync (1 336 → 1 339 lines); this sync reflects the current file. The previous file listed values from transfer/closing/warranty/wholesale stylesheets that are not part of the reported design source; they were removed rather than kept as stale tokens.

## Colors
**37 distinct representations**: 33 hex values (hex case normalised to upper case; alpha suffixes kept as written), the `white` keyword recorded as `#FFFFFF`, the `transparent` keyword, and 2 `rgb()` forms. Six are declared as custom properties; the rest are literals documented with a documentation alias only.

### Custom properties declared in the source
All six live in the `:root` block of `apps/web/src/style.css` and are the complete token layer. Every entry names its source path.

| Token | Value | Source | Used for |
|---|---|---|---|
| `--wine` | `#7A1F3D` | `apps/web/src/style.css` | primary action, active navigation, focus ring, selected state, accents |
| `--hover` | `#5B162D` | `apps/web/src/style.css` | primary action hover only |
| `--tint` | `#F5E8ED` | `apps/web/src/style.css` | contextual and selected backgrounds, chips, notices, hover fill |
| `--page` | `#F8F6F4` | `apps/web/src/style.css` | canvas, table head, quiet surfaces, neutral fills |
| `--border` | `#DED7DA` | `apps/web/src/style.css` | decorative dividers, panel and control edges, table row separators |
| `--muted` | `#6B6267` | `apps/web/src/style.css` | secondary text, labels, placeholders, quiet marks, purchase-field boundary |

### Custom property referenced but never declared
None in `apps/web/src/style.css`: `--border` (135 references), `--muted` (127), `--wine` (78), `--page` (32), `--tint` (21) and `--hover` (1) all resolve to the `:root` block. No dangling `var()` reference exists in the current design source.

### Literal values (documentation aliases, not custom properties)
The table holds every color representation the source writes literally, including the six base values repeated as literals across the rules and the `white`/`transparent` keywords. The alias is documentation only; the value is the token. Ordered by occurrence count.

| Alias | Literal value | Occurrences | Source | Usage (first selector / role) |
|---|---|---:|---|---|
| `surface` | `#FFFFFF` | 106 | `apps/web/src/style.css` | `button` (first literal at line 20); panel, card, input and surface fill / text on wine |
| `transparent` | `transparent` | 19 | `apps/web/src/style.css` | `.eye`; transparent backgrounds, borders and underlines |
| `ink` | `#242124` | 18 | `apps/web/src/style.css` | `:root`; body text, form values, headings |
| `received-ink` | `#047857` | 7 | `apps/web/src/style.css` | `.pending-list .pending-status.status-received`; received status text, cash dot |
| `soft-shadow` | `#2421240D` | 7 | `apps/web/src/style.css` | `.login-card` box-shadow; rest shadow color |
| `action-alert` | `#BA1A1A` | 7 | `apps/web/src/style.css` | `.transfer-action-badge`; pending-action count badge, destructive confirm |
| `warning-border` | `#E8CF86` | 7 | `apps/web/src/style.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected`; warning edge |
| `warning-bg` | `#FFFBEF` | 7 | `apps/web/src/style.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected`; warning fill |
| `warning-ink` | `#805400` | 6 | `apps/web/src/style.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected`; warning text |
| `reject-ink` | `#991515` | 5 | `apps/web/src/style.css` | `.transfer-decision .transfer-reject`; destructive action text |
| `received-bg` | `#ECFDF5` | 4 | `apps/web/src/style.css` | `.pending-list .pending-status.status-received`; received and closed restitution fill |
| `shortage-border` | `#FFDAD6` | 4 | `apps/web/src/style.css` | `.receipt-discrepancy.shortage`; shortage edge |
| `shortage-bg` | `#FFF0F0` | 4 | `apps/web/src/style.css` | `.receipt-discrepancy.shortage`; shortage fill |
| `disabled-ink` | `#595459` | 3 | `apps/web/src/style.css` | `.count-corrections button:disabled`; disabled label, retired state text |
| `received-border` | `#A7F3D0` | 3 | `apps/web/src/style.css` | `.pending-list .pending-status.status-received`; received edge, cash motive active edge |
| `reject-border` | `#CCAAAA` | 3 | `apps/web/src/style.css` | `.transfer-decision .transfer-reject`; destructive outline |
| `disabled-bg` | `#EFEDEF` | 3 | `apps/web/src/style.css` | `.count-corrections button:disabled`; disabled fill, retired state fill |
| `decision-backdrop` | `rgb(36 33 36 / 45%)` | 3 | `apps/web/src/style.css` | `.transfer-decision-backdrop`; decision, restitution and count backdrops |
| `disabled-border` | `#AAA5AA` | 2 | `apps/web/src/style.css` | `.count-corrections button:disabled`; disabled outline, retired state edge |
| `approved-border` | `#D9B3C1` | 2 | `apps/web/src/style.css` | `.transfer-outcome-metrics.approved dl:last-child`; approved summary edge, correction kind edge |
| `tint` | `#F5E8ED` | 2 | `apps/web/src/style.css` | `:root`; tint fill repeated on approved summary |
| `page` | `#F8F6F4` | 2 | `apps/web/src/style.css` | `:root`; canvas and quiet fill |
| `decision-shadow` | `rgb(0 0 0 / 20%)` | 2 | `apps/web/src/style.css` | `.transfer-decision-modal`; decision and count modal shadow |
| `restitution-ink` | `#065F46` | 1 | `apps/web/src/style.css` | `.transfer-restitutions .restitution-closed`; closed restitution text |
| `approved-ink` | `#22633B` | 1 | `apps/web/src/style.css` | `.pending-status.status-approved`; approved text |
| `history-positive` | `#23815A` | 1 | `apps/web/src/style.css` | `.transfer-history li::before`; history timeline dot |
| `modal-shadow` | `#24212433` | 1 | `apps/web/src/style.css` | `.transfer-review`; review modal shadow |
| `creation-backdrop` | `#24212466` | 1 | `apps/web/src/style.css` | `.transfer-creation .creation-dialog-backdrop`; creation dialog backdrop |
| `review-backdrop` | `#24212473` | 1 | `apps/web/src/style.css` | `.review-backdrop`; review modal backdrop |
| `hover` | `#5B162D` | 1 | `apps/web/src/style.css` | `:root`; primary hover token declaration |
| `muted` | `#6B6267` | 1 | `apps/web/src/style.css` | `:root`; muted text token declaration |
| `wine` | `#7A1F3D` | 1 | `apps/web/src/style.css` | `:root`; wine token declaration |
| `restitution-border` | `#A7D9C3` | 1 | `apps/web/src/style.css` | `.transfer-restitutions .restitution-closed`; closed restitution edge |
| `border` | `#DED7DA` | 1 | `apps/web/src/style.css` | `:root`; border token declaration |
| `approved-bg` | `#EDF7F0` | 1 | `apps/web/src/style.css` | `.pending-status.status-approved`; approved fill |
| `notice-overlay` | `#F5E8ED99` | 1 | `apps/web/src/style.css` | `.login-notice`; translucent tint notice fill |
| `variant-overlay` | `#F8F6F466` | 1 | `apps/web/src/style.css` | `.variant`; translucent page fill on mobile variant rows |

### Color groups
Every color group present in the system artifact, with only values found in the source:

| Group | Count | Members |
|---|---:|---|
| Base | 8 | `surface`, `ink`, `wine`, `muted`, `tint`, `border`, `page`, `hover` |
| State | 9 | `received-bg`, `received-border`, `received-ink`, `approved-bg`, `approved-ink`, `approved-border`, `restitution-border`, `restitution-ink`, `history-positive` |
| Warning and difference | 8 | `warning-bg`, `warning-border`, `warning-ink`, `shortage-bg`, `shortage-border`, `reject-ink`, `reject-border`, `action-alert` |
| Surface, overlay and disabled | 12 | `soft-shadow`, `transparent`, `disabled-bg`, `disabled-border`, `disabled-ink`, `decision-backdrop`, `modal-shadow`, `creation-backdrop`, `notice-overlay`, `variant-overlay`, `review-backdrop`, `decision-shadow` |
| **Total** | **37** | every representation in `apps/web/src/style.css` |

### Contrast facts (measured on the tokens above)
| Pair | Ratio | Reading |
|---|---|---|
| `ink` on `surface` | 15.9:1 | body text |
| `muted` on `surface` | 5.89:1 | secondary text, passes AA |
| `muted` on `page` | 5.46:1 | quiet labels on canvas |
| `muted` on `tint` | 4.95:1 | quiet labels on selected surfaces, passes AA |
| `wine` on `surface` | 10.0:1 | primary text, active nav |
| `surface` on `wine` | 10.0:1 | primary button label |
| `approved-ink` on `approved-bg` | 6.57:1 | approved state label |
| `disabled-ink` on `disabled-bg` | 6.36:1 | disabled label |
| `warning-ink` on `warning-bg` | 6.37:1 | warning/difference note |
| `received-ink` on `received-bg` | 5.21:1 | received status |
| `reject-ink` on `surface` | 8.49:1 | destructive action |
| `border` on `surface` | 1.42:1 | decorative divider only, never a control boundary |
| `disabled-border` on `disabled-bg` | 2.08:1 | disabled control outline, exempt from 1.4.11 |

## Typography
**One family declared**: `Inter, sans-serif` (`apps/web/src/style.css:4`). `apps/web/src/main.tsx` imports the local `@fontsource/inter` 5.3.0 files for weights 400, 500, 600 and 700; the product never asks a CDN for a glyph. `font-family: inherit` appears once on the purchase note textarea (`apps/web/src/style.css:910`). No monospace stack is declared in the current design source, so the system documents no second family and an artboard must use `Inter, sans-serif` with the generic `sans-serif` fallback only.

Base size `14px` on `:root`. **16 numeric sizes**, no `inherit` size:

| Size | Occurrences | Source | Role in the product |
|---|---:|---|---|
| `10px` | 6 | `apps/web/src/style.css` | bottom-nav badge, compact mobile flow label, purchase metric label |
| `11px` | 47 | `apps/web/src/style.css` | small print, table heads, badges, pager, captions |
| `11.5px` | 1 | `apps/web/src/style.css` | stock chip |
| `12px` | 91 | `apps/web/src/style.css` | labels, secondary body, nav, metadata, identity |
| `12.5px` | 1 | `apps/web/src/style.css` | stock kind explanation line |
| `13px` | 36 | `apps/web/src/style.css` | body, inputs, table cells, messages |
| `13.5px` | 1 | `apps/web/src/style.css` | stock kind choice title |
| `14px` | 10 | `apps/web/src/style.css` | root base size, compact headings |
| `15px` | 3 | `apps/web/src/style.css` | decision recovery heading, pending card heading |
| `16px` | 4 | `apps/web/src/style.css` | variant value, creation heading, overview heading |
| `17px` | 2 | `apps/web/src/style.css` | pending list heading, count-corrections sub-heading |
| `18px` | 8 | `apps/web/src/style.css` | brand mark, top bar, logo, history total, overview total |
| `20px` | 7 | `apps/web/src/style.css` | login logo, mobile h1, review modal heading, purchase/search headings |
| `22px` | 11 | `apps/web/src/style.css` | `h1`, login h1, decision headings, purchase total, cash h1 |
| `24px` | 7 | `apps/web/src/style.css` | login h1, detail/outcome values, receipt quantities, count heading |
| `26px` | 2 | `apps/web/src/style.css` | metrics lead figure, cash lead band figure |

Weights: `400` (11), `500` (3), `600` (70), `700` (21). Line heights: fixed `14px`, `16px`, `18px`, `20px`, `22px`, plus ratios `1.5` and `1.6`. Dense rows use the fixed 16/18/20/22px values; prose uses 1.5–1.6.

Letter spacing: **8 values** — `0` (7), `.03em` (3), `.04em` (10), `.06em` (5), `.08em` (1), `-.015em` (3), `-.02em` (3), `-.025em` (1). Numerals: `font-variant-numeric: tabular-nums` appears on 36 declarations across tables, prices, totals, metrics, cash, pager and history timestamps.

## Spacing
**32 distinct positive lengths** appear in `padding`, `gap` and `margin`; 21 form the reusable scale below and the rest are one-off offsets listed after it. This is a selected scale, not every positional value in the source.

| Value | Occurrences | Source | Role |
|---|---:|---|---|
| `1px` | 3 | `apps/web/src/style.css` | location-tab count padding, hairline seams |
| `2px` | 24 | `apps/web/src/style.css` | badge padding, icon and text offsets |
| `3px` | 5 | `apps/web/src/style.css` | chip and badge padding, compact marks |
| `4px` | 47 | `apps/web/src/style.css` | brand padding, sidebar nav gap, control gap |
| `5px` | 4 | `apps/web/src/style.css` | compact pager control padding, field grid gap |
| `6px` | 58 | `apps/web/src/style.css` | small margins, toggle and control spacing |
| `7px` | 5 | `apps/web/src/style.css` | compact select and button padding |
| `8px` | 103 | `apps/web/src/style.css` | base button gap/padding, field padding, row rhythm |
| `9px` | 5 | `apps/web/src/style.css` | purchase field and kind padding |
| `10px` | 62 | `apps/web/src/style.css` | brand gap, input padding, compact table padding |
| `12px` | 130 | `apps/web/src/style.css` | button horizontal padding, sidebar padding, panel gap |
| `14px` | 32 | `apps/web/src/style.css` | login notice padding, kind-choice padding, card padding |
| `16px` | 88 | `apps/web/src/style.css` | main gap, panel padding, table cell padding |
| `18px` | 6 | `apps/web/src/style.css` | count-corrections gap, cash panel padding |
| `20px` | 27 | `apps/web/src/style.css` | pending summary padding, login footer and card spacing |
| `22px` | 3 | `apps/web/src/style.css` | metrics sold block padding |
| `24px` | 31 | `apps/web/src/style.css` | heading/panel padding, modal padding |
| `28px` | 2 | `apps/web/src/style.css` | login submit margin-top, metrics bottom padding |
| `32px` | 5 | `apps/web/src/style.css` | login header padding, heading padding |
| `40px` | 3 | `apps/web/src/style.css` | login card padding, main left padding |
| `48px` | 1 | `apps/web/src/style.css` | login main vertical padding |

One-off positive offsets outside the 21-step scale: `11px`, `26px`, `34px`, `36px`, `42px`, `44px`, `54px`, `80px`, `96px`, `112px`, `240px`; the only negative overlap is `-1px`. Compound paddings and margins combine scale steps, for example `5px 12px`, `7px 11px`, `8px 12px`, `10px 12px`, `10px 14px`, `12px 16px`, `14px 16px`, `16px 18px`, `20px 24px`, `24px 32px`, `80px 24px 24px 40px`, `16px 18px 14px`.

## Radius
**8 simple radius values** remain in `apps/web/src/style.css`; no directional or corner forms are declared.

| Value | Occurrences | Source | Role |
|---|---:|---|---|
| `4px` | 34 | `apps/web/src/style.css` | buttons, inputs, `.results`, inventory panels, field and menu surfaces |
| `8px` | 31 | `apps/web/src/style.css` | login logo/input, mobile cards, transfer panels, cash panel and band, purchases metrics |
| `6px` | 21 | `apps/web/src/style.css` | notice lines, pending status, transfer panels, modal bodies, count cards |
| `0` | 10 | `apps/web/src/style.css` | navigation strips, tabs, bottom nav meet square; resets on cards and the mobile presubmit |
| `3px` | 7 | `apps/web/src/style.css` | polarity, badge, current page, cash kind, adjustment kind, metrics mix bar |
| `999px` | 7 | `apps/web/src/style.css` | transfer action badge, stock chip, purchase kind, purchase/scrap bar, cash provenance, cash motive state |
| `50%` | 4 | `apps/web/src/style.css` | internal dot, stock kind dot, cash dot, history dot |
| `12px` | 2 | `apps/web/src/style.css` | login card, transfer review modal |

## Shadows
**5 values plus the `none` reset.** Inseparable from motion: no shadow animates with scroll.

| Value | Occurrences | Source | Role |
|---|---:|---|---|
| `0 1px 2px #2421240D` | 7 | `apps/web/src/style.css` | rest shadow of login card, stock kind choice, mobile location, product card, mobile pager, purchases metrics and cash panel |
| `0 16px 48px rgb(0 0 0 / 20%)` | 2 | `apps/web/src/style.css` | transfer decision modal and count modal |
| `0 20px 50px #24212433` | 1 | `apps/web/src/style.css` | transfer review modal |
| `inset 0 0 0 1px var(--wine)` | 1 | `apps/web/src/style.css` | pressed stock kind choice |
| `inset 0 0 0 3px white` | 1 | `apps/web/src/style.css` | pressed stock kind dot inner ring |
| `none` | 1 | `apps/web/src/style.css` | mobile presubmit review reset |

The source writes the shadow hex suffix in lower case (`#2421240d`); it is normalised to upper case here exactly as the previous sync did. No other shadow value exists in `apps/web/src/style.css`.

## Motion
`apps/web/src/style.css` declares **no motion values**: 0 transitions, 0 animations, 0 `@keyframes`, 0 duration tokens, 0 easing curves, 0 stagger systems and 0 `prefers-reduced-motion` queries. Feedback is immediate state change: `button:not(:disabled):hover` fills `--tint`, `.primary:not(:disabled):hover` fills `--hover`, `:focus-visible` paints the wine outline, and pressed choices/kind dots change border and shadow. There is no scroll-linked animation and nothing animates with scroll.

| Declaration | Count in source | Notes |
|---|---:|---|
| `transition` | 0 | none declared |
| `animation` | 0 | none declared |
| `@keyframes` | 0 | none declared |
| duration values | 0 | no `transition`/`animation` duration exists to record |
| easing curves | 0 | no `ease`/`ease-out`/`ease-in-out`/`cubic-bezier` declaration exists |
| stagger | 0 | none declared |
| `@media (prefers-reduced-motion: …)` | 0 | no motion to disable; artboards must still respect reduced motion for any motion they add |

## Layout and breakpoints
| Constant | Value | Source |
|---|---|---|
| Sidebar width | `240px`, fixed, white, 12px padding | `.sidebar` (`apps/web/src/style.css`) |
| Top bar height | `56px`, fixed, white, `left: 240px`, `padding: 0 24px 0 16px` | `.app-header` (`apps/web/src/style.css`) |
| Main desktop padding | `80px 24px 24px 40px`, `margin-left: 240px` | `.inventory-main` (`apps/web/src/style.css`) |
| Content max width | `1400px` (transfer creation); login card `420px`; creation dialog `480px`; decision modal `min(760px, 100%)`; review modal `720px` (`680px` presubmit); restitution/count modals `min(720px, 100%)` | `apps/web/src/style.css` |
| Workspace splits | `minmax(0,1fr) 300px` (creation catalog/cart); `minmax(180px,1fr) 2fr` (route controls); `minmax(0,1fr) 320px` (pending detail); `minmax(0,1fr) minmax(0,372px)` (cash columns); `minmax(0,1fr) minmax(0,1.15fr)` (metrics bottom) | `.transfer-creation`, `.pending-detail-grid`, `.cash-columns`, `.metrics-bottom` (`apps/web/src/style.css`) |
| Panel padding | `24px` heading/panels; `40px` login card; `16px 18px` cash panel; `16px 18px 14px` purchases panel; `24px` modals; `16px` at `767px` | `apps/web/src/style.css` `@media (max-width: 767px)` |
| Control target | `44px` minimum on operational forms, cash/purchase fields, decision and pending controls; compact exceptions `42px` (receipt quantities, decision action buttons), `40px` (purchase kind button), `36px` (kind filter, transfer CTA) | `apps/web/src/style.css` |
| Dense row height | `40px` head / `44px` body on the base table; `10px 8px` cash-table cells; `12px 16px` pending/review table cells; `10px 8px` creation table cells | `table`, `th`, `td`, `.cash-table`, `.transfer-pending`, `.transfer-creation` (`apps/web/src/style.css`) |
| Mobile shell | `390px` max width, bottom nav `64px`, `112px` clearance (`96px` when bottom nav present), nav item min `92px` × `44px` | `.warehouse`, `.bottom-nav` (`apps/web/src/style.css`) |
| Breakpoints | 6 distinct max-width (`1150`, `1100`, `1050`, `820`, `767`, `600`), 1 min-width (`601`), 1 container query (`620px`); 24 `@media` declarations, 1 `@container` | `apps/web/src/style.css` |

`767px` is the desktop→mobile shell switch; `1150px` stacks pending detail and the creation grid; `1100px` stacks cash columns and folds metrics figures; `1050px` folds the purchase line and creation grid; `820px` stacks stock kind choices, metric sub-layout and cash period; `600px` turns tables into cards and full-width mobile sheets; `601px` restores the creation table button cap; the `620px` container query gives the cash author column its floor.

## Component rules
- **Shell.** Fixed `240px` white sidebar with the wine brand, `12px` nav gap steps of `4px`, the active destination as `tint` with a `2px` wine left marker and `12px/600` label, and an identity footer on `page` with a `1px` border, `12px` text and muted secondary line. Fixed `56px` top bar `left: 240px` with the screen name at `18px` and the assigned location at `12px`, `muted` label with `#242124` value. Source: `.sidebar`, `.side-nav`, `.identity`, `.app-header` (`apps/web/src/style.css`).
- **Page heading.** White bordered `4px`-radius panel with `24px` padding; `h1` `22px/600/-.015em`; one `13px` muted line under it at `line-height: 18px`; `.title-row` spreads heading and CTA `16px` apart; CTA height `36px`. Source: `.inventory-main`, `.inventory-heading`, `h1`, `.title-row` (`apps/web/src/style.css`).
- **Panel.** White, `1px` border, `4px` radius for main panels and `8px` radius for transfer, cash, purchase, product-card and modal-family surfaces; rest shadow `0 1px 2px #2421240D`; `16px` gap; headings `18px/600` with a `12px` muted line. Source: `.inventory-heading`, `.results`, `.cash-panel`, `.transfer-creation .creation-catalog`, `.purchases-metrics` (`apps/web/src/style.css`).
- **Primary action.** Wine fill, white `600` label, wine border, `4px` radius, `8px 12px` padding; hover to `--hover`; disabled keeps white text at `opacity: .72` (`.primary:disabled`). The count/correction disabled family swaps to the full disabled set `#EFEDEF`/`#595459`/`#AAA5AA`. Source: `.primary`, `.count-corrections button:disabled` (`apps/web/src/style.css`).
- **Secondary action.** White fill, `1px` `--border` boundary, `4px` radius, `8px 12px` padding, ink label; hover fills `--tint`; base focus ring is wine `2px` with `3px` offset; disabled cursor is not-allowed with `--muted` label and no hover fill. Purchase and motive inputs override the boundary to `--muted`; base buttons/inputs keep `--border`. Source: `button`, `input`, `.purchase-field input, .purchase-field select`, `.cash-motives-inline input` (`apps/web/src/style.css`).
- **Focus.** `outline: 2px solid var(--wine); outline-offset: 3px` on every base focusable element; the modal and toolbar variants tighten to `2px` offset (`.transfer-decision-modal:focus`, `.count-modal:focus`, `.transfer-status-toolbar select:focus-visible`), dense creation/pending controls use `-2px`, and the bottom nav uses `-3px`; `.transfer-creation ... button.primary:focus-visible` flips the outline to white. Source: `button:focus-visible`, `.transfer-decision-modal`, `.bottom-nav a:focus-visible`, `.transfer-creation` (`apps/web/src/style.css`).
- **Field.** White, `1px` boundary (`--border` by default, `--muted` on purchase fields and motive input), `4px` radius (`8px` on login input), `8px 12px` padding (`10px 14px` login), placeholder `--muted` at `opacity: .75`; `min-height: 44px` in operational forms and `min-width: 240px` on period selects. Labels are uppercase `11–12px/600` with `.04em` or `.06em` tracking. Textarea in purchase note is `min-height: 56px`; count/restitution forms use `min-height: 100px`. Source: `input`, `.login-card`, `.purchase-field`, `.count-form`, `.cash-form`, `.metrics-period-field`, `.cash-period-field` (`apps/web/src/style.css`).
- **Tag vs chip.** `badge` = `2px 6px`, `3px` radius, `page` fill, `1px` `--border`, `muted` `600`, `white-space: nowrap`; `polarity` = `3px 7px`, `3px` radius, `page` fill, `1px` `--border`, `11px`; `stock-chip` = `3px 10px`, `999px` radius, `tint` fill, `wine` `11.5px/600`; `transfer-action-badge` = `2px 6px`, `999px` radius, `#BA1A1A` fill, white `11px/700`, with zero/unknown falling back to `page`/`muted`/`border`. Status pill `.pending-status` is `6px 10px`, `6px` radius, `12px/600`, `tint`/`wine`/`border` by default, received `#ECFDF5`/`#047857`/`#A7F3D0`, approved `#EDF7F0`/`#22633B`, rejected `page`/`muted`. Receipt discrepancy is `4px 8px`, `4px` radius, `12px` with shortage `#FFF0F0`/`#FFDAD6`/`#BA1A1A` and excess `#FFFBEF`/`#E8CF86`/`#805400`; closed restitution is `4px 8px`, `4px` radius, `12px/600`, `#ECFDF5`/`#A7D9C3`/`#065F46`. Source: `.badge`, `.polarity`, `.stock-chip`, `.transfer-action-badge`, `.pending-status`, `.receipt-discrepancy`, `.transfer-restitutions .restitution-closed` (`apps/web/src/style.css`).
- **Table.** Full width, `13px`, collapsed borders; `40px` uppercase `muted` `11px/600/.03em` head on `page`; `44px` rows; `0 16px` cell padding; `1px` `--border` bottom; numeric columns from the fifth column right-aligned with tabular numerals, fourth column centred, dense rows `white-space: nowrap`. `.cash-table` overrides to `10px 8px` cells, normal wrapping, a `150px` numeric floor with nowrap amounts and a container-query author floor of `112px` at `620px`; `.metrics-table` uses `9px 0` cells and `20px` rank column; `.transfer-review`/`.transfer-pending` tables use `12px 16px` cells. Source: `table`, `th`, `td`, `.cash-table`, `.metrics-table`, `.transfer-review .review-table`, `.transfer-pending` (`apps/web/src/style.css`).
- **Search, filters and kind filter.** `.filters` white bordered `4px` panel, `12px` padding, `12px` gap; `.search-field` flex max `320px`, input `13px` with `padding-left: 36px` and muted search icon; `.filter-pair` `6px` gap with muted `12px` labels and `7px` select padding; `.kind-filter` is a `4px`-radius segmented control with `min-height: 36px`, `14px` horizontal padding and selected = `tint`/wine/600; `.stock-kind-step` is a 2-column grid (`12px` gap) of `.stock-kind-choice` cards, `min-height: 44px`, `14px 16px` padding, `8px` radius, white with rest shadow, pressed = wine border + `inset 0 0 0 1px var(--wine)` + wine title and a `16px` dot that fills wine with `inset 0 0 0 3px white`; `.stock-kind-line` is the tint/wine `12.5px/1.5` notice at `10px 14px`, `6px` radius. Source: `.filters`, `.search-field`, `.kind-filter`, `.stock-kind-step`, `.stock-kind-choice`, `.stock-kind-line` (`apps/web/src/style.css`).
- **Pager.** `page` strip with `12px 16px` padding, `11px`, `muted`, `12px` gap; `.page-controls` `6px` gap with `12px` select (`6px` padding) and `5px 10px` buttons; disabled button `opacity: .55`; `.current-page` is `wine`/white `700` at `7px 11px`, `3px` radius. On mobile the pager becomes a white `8px`-radius card with `12px` padding, `28px` square icon buttons and centred current page. Source: `.pager`, `.page-controls`, `.current-page` (`apps/web/src/style.css`).
- **Stock and mobile product card.** At `767px` the inventory list becomes white `8px`-radius cards (`border: 1px`, `overflow: hidden`, rest shadow) with a `12px 14px` header and `14px/700/-.02em` title; `.variants` column gap `10px`, `12px` padding; `.variant` white/tinted `#F8F6F466` `6px` radius with `12px` padding; polarity tile `28px` square white with wine `14px`; available quantity `18px/22px`; bottom row `12px muted`, bold price `16px` with `#242124`, tabular numerals. Source: `.product-card`, `.variant`, `.quantity`, `.variant-bottom` (`apps/web/src/style.css`).
- **Metrics workspace.** `h1` `22px/600/-.015em`; `h2` `11px/600/.04em` uppercase muted; `.metrics-topline` flex space-between with `18px` bottom padding and `1px` bottom border; `.metrics-stamp` `12px muted`; `.metrics-period-field select` min `240px` × `44px`. `.metrics-figures dl` is a 4-column hairline grid (`24px` left padding, first cell padding-left 0) with `12px` gap between label `11px/600/.04em` muted and `26px/700/-.02em` tabular value plus `12px muted` note. `.metrics-today-line` is a `96px` label column and `minmax(0,1fr)` body over 5 `18px/600` readings; `.metrics-bottom` is `minmax(0,1fr) minmax(0,1.15fr)` with `40px` gap and `28px` vertical padding; mix bars are `6px` tall `tint` track with `wine` fill and `3px` radius; `.metrics-scrap` is `112px` label + flex wrap strip with `#047857` totals. At `1100px` figures fold to 2 and bottom stacks; at `767px` figures stack to 1, today readings stack and mix bars hide. Source: `.metrics-workspace` through `.metrics-scrap` (`apps/web/src/style.css:930–1064`).
- **Cash workspace.** `h1` `22px/700/-.015em`; lede `13px` muted capped at `70ch`; `.cash-period` white `8px`-radius `12px 16px` bar with `6px` gap label/select and `.cash-provenance` pill (`999px`, `page`, `--border`, `4px 12px`, `12px`) carrying a `7px` `#047857` dot; `.cash-band` is a 4-column `gap: 1px` band on `--border` with `8px` radius and cells white `16px 18px`, `12px muted` label, `22px/700/-.02em` tabular value (lead `26px` wine), left sign `#BA1A1A`, right sign `#047857`; `.cash-columns` is `minmax(0,1fr) minmax(0,372px)` gap `20px`; `.cash-panel` white `8px` radius `16px 18px` soft shadow; `.cash-table` `13px` with `10px 8px` cells; `.cash-kind` is a labelled `3px` badge (`2px 6px`, `11px/600/.04em`, uppercase) with gasto `#FFF0F0`/`#FFDAD6`/`#BA1A1A`, aporte `#ECFDF5`/`#A7F3D0`/`#047857`, recaudación `#FFFBEF`/`#E8CF86`/`#805400`, corrección `tint`/`#D9B3C1`/wine; `.cash-form` is an `8px` grid with `44px` inputs/selects/textarea and a 3-way `.cash-kinds` segmented set (`page`, `6px` radius, white pressed, `--muted` border); evidence preview is `72px` square `4px` radius; `.cash-problem` uses the shortage pair, `.cash-frozen`/`.cash-truncated` use the warning pair with wine left rule; `.cash-notice` uses `#047857`. At `1100px` columns stack and band folds to 2; at `820px` band folds to 1 and author column hides. Source: `.cash-workspace` through `.cash-footnote` (`apps/web/src/style.css:1075–1290`).
- **Purchases.** `.purchases-metrics` is a 3-column white `8px`-radius band with rest shadow, `12px 16px` cells separated by `1px` `--border`, first cell `tint`; `dt` `10px/600/.08em` uppercase muted, `dd` `20px/700` tabular (total `24px` wine), sub note `11px muted`. `.purchases-tabs` is a `44px` tab row with `2px` wine bottom border and wine/600 selected label; `.purchases-bar` is an `86px × 6px` `999px` `tint` bar with wine fill and `11px` muted percentage; `.purchase-line` is a 5-column subgrid (`minmax(0,1.25fr) minmax(0,108px) minmax(0,1fr) minmax(0,1fr) auto`) with `5px 12px` gaps and `11px/600/.06em` uppercase labels; `.purchase-field` inputs/selects are `44px`, `4px` radius, `--muted` boundary, `9px 10px` padding; `.purchase-settle` is a 2-column settle block with `22px` total; `.purchases-note` is the warning `4px` notice (`10px 12px`, `12px/1.5`). At `1050px` the line stacks to 2 columns; at `767px` metrics stack, tabs wrap and settle stacks. Source: `.purchases` through `.purchase-settle` (`apps/web/src/style.css:850–925`).
- **Transfer creation and review.** `.transfer-creation` max `1400px` with `16px` column gap; all creation controls are at least `44px` with wrapping labels and `-2px` focus offsets; route controls are a white `8px`-radius `16px` panel in `minmax(180px,1fr) 2fr`; catalog/cart `8px` radius, cart is `300px` wide with `16px` padding, article rows separated by a top border, stepper is `84px` input plus `44px` buttons; creation dialog is `480px` wide, white, `8px` radius, `24px` padding on `#24212466` backdrop. `.transfer-review` is `720px` (`680px` presubmit), `12px` radius, `0 20px 50px #24212433`, header/body `24px`, route boxes radius `6px`, footer on `page`; presubmit becomes full-screen `page` at `600px`. Source: `.transfer-creation`, `.transfer-review` (`apps/web/src/style.css:227–430`).
- **Transfer pending, detail and decision.** Pending headings are white `8px`-radius `24px` panels; `.pending-list` flattens its heading to transparent and `0` padding; counters and toolbar are white `8px` radius `12px 16px` panels; `.pending-status` pills use `6px` radius `12px/600`; `.pending-detail-grid` is `minmax(0,1fr) 320px` gap `20px`; detail panels are white `8px` radius with `20px` padding (`6px` radius for detail items, summary and history); `.transfer-decision-modal` is `min(760px, 100%)`, `6px` radius, `0 16px 48px rgb(0 0 0 / 20%)` on `rgb(36 33 36 / 45%)` backdrop, `24px` sections, reject `#991515`/`#CCAAAA`, confirm `#BA1A1A` fill with white label; `.transfer-outcome-metrics` is a 2-column `12px` grid of `page` cards with `24px/700` tabular values; approved summary is `tint`/`#D9B3C1`/wine; history dots are `12px` `50%` `#23815A` with a `2px` white ring, last dot wine or `#BA1A1A`; impact notice uses warning pair radius `4px`. At `1150px` detail stacks; at `767px` comparison tables become 2-column cards, decisions stack and modal padding drops to `16px`. Source: `.transfer-pending` through `.transfer-history` (`apps/web/src/style.css:440–725`).
- **Restitution and count corrections.** Closed restitution uses `#ECFDF5`/`#A7D9C3`/`#065F46` at `4px 8px`, `4px` radius, `12px/600`; restitution cards/forms are white `6px`-radius `20px` panels; quantity cards are `page` `4px` radius with `24px` tabular values; modal is `min(720px, 100%)`, `6px` radius, `24px` sections on `rgb(36 33 36 / 45%)` backdrop; at `767px` padding becomes `16px`. Count corrections use white `6px`-radius `20px` cards, `.count-recovery` on `page` with `4px` wine left rule, `22px` h2, `24px` tabular metrics, `44px` action buttons with wine outline, and the disabled set `#595459`/`#AAA5AA`/`#EFEDEF`; `.count-modal` is `min(720px, 100%)`, `6px` radius, `0 16px 48px rgb(0 0 0 / 20%)`. Source: `.transfer-restitutions`, `.count-corrections`, `.count-modal` (`apps/web/src/style.css:733–835`).
- **Login.** `.login-card` white, `1px` border, `12px` radius, `40px` padding, width `420px`, rest shadow; intro logo `48px` wine `8px` radius; `h1` `24px/700/-.025em`; labels uppercase `12px/600/.04em`; inputs `8px` radius, `10px 14px` padding; notice `#F5E8ED99` on `8px` radius with wine icon; submit `8px` radius `10px 16px`; footer `20px 32px` muted `12px`; at `767px` card padding `32px` and header/footer `20px 16px`. Source: `.login-card`, `.login-header`, `.login-notice`, `.login-submit`, `.login-footer` (`apps/web/src/style.css:36–60`, `157–160`).
- **Mobile shell.** At `767px` the warehouse shell becomes a `390px` column with `1px` side borders, sticky white header, `padding-bottom: 112px`, and a `64px` fixed white bottom nav capped at `390px` with horizontal snap, hidden scrollbar and items `min-width: 92px`, `min-height: 44px`, `6px 8px` padding, `11px`, active wine with `48px × 2px` underline; pager becomes an `8px`-radius white card; `.app-shell:not(.warehouse)` reflows its sidebar/header static with `16px` padding. Source: `@media (max-width: 767px)` shell block (`apps/web/src/style.css:157–225`, `837–855`).
- **Adjustment kinds and cash motives administration.** `.adjustment-kinds` is a `44px` tab row with `2px` bottom border, wine selected label and `0` radius; `.adjustment-kind` is a `1px 7px`, `3px` radius, `11px/600` tint/wine badge; `.cash-motives-state` is a `999px` pill `2px 8px` with active `#ECFDF5`/`#A7F3D0`/`#047857` and retired `#EFEDEF`/`#AAA5AA`/`#595459`; `.cash-motives-guard` is the warning `4px` notice (`12px 18px`); inline form labels are `12px muted`, inputs `44px` with `--muted` border; archived summary is `44px` min with wine disclosure mark. Source: `.adjustment-kinds`, `.adjustment-kind`, `.cash-motives-*` (`apps/web/src/style.css:1290–1339`).

## Defects found
- No dangling custom property exists in the current design source: `apps/web/src/style.css` declares six tokens and references only those six. The `var(--ink)` defect recorded by the 2026-12-19 32-file scan was in stylesheets outside the current design source; `apps/web/src/style.css` contains no `var(--ink)` reference.
- No undeclared color or radius token is referenced in `apps/web/src/style.css`.
- The source writes `#2421240d` in lower case and `white` as a keyword; both are normalised here (`#2421240D`, `#FFFFFF`) by the established documentation convention, not as new tokens.

## Sync history
- 2026-11-20 — first sync; 16 stylesheets, 69 colors.
- 2026-11-22 — sync after Caja work; no token change; `.cash-*` documented.
- 2026-11-23 — sync after metrics work; no token change.
- 2026-12-04 — sync added consolidated metrics, warranty tray and warehouse warranty desk; added monospace family, two rings, one letter spacing, two layout custom properties, two breakpoints.
- 2026-12-19 — full re-scan of 32 stylesheets; stale paths fixed; 20 files → 32 files; colors 69 → 64; sizes 16 → 19; shadows 11 → 17 plus `none`; motion section added; branch decision, metrics, cash, overlay and ledger/proforma/wholesale/transfer components documented; `var(--ink)` defect widened to three files.
- 2026-12-22 — sync restricted to the sole design source reported by `gentle_design list`, `apps/web/src/style.css` (1 339 lines); tables regenerated from it; 32-file scan retired; colors 64 → 37; sizes 19 + inherit → 16; fonts 2 → 1; radii 10 simple + 7 directional → 8 simple; shadows 17 + none → 5 + none; motion section retained with 0 declarations; component rules now cite `apps/web/src/style.css` only; Artboard self-check refreshed for `design/system.html`.

## Artboard self-check
### `design/system.html` (2026-12-22)

Checked after the sync by extracting every color literal, `font-family`, `font-size`, `border-radius` and `box-shadow` from the artboard's CSS and inline styles and comparing them with the tables above, then checking the file for external URLs, remote fonts, images and scripts.

- **Colors**: every swatch and demo value belongs to the 37-representation set above across the four groups (Base 8, State 9, Warning and difference 8, Surface/overlay/disabled 12); the swatch grids render all 37 values. No value outside the tables remains.
- **Fonts**: only `Inter, sans-serif` with the generic `sans-serif` fallback (plus `inherit` for controls/code); no external font request, no monospace stack (not declared by the source), no downloaded font, no image.
- **Type sizes**: only the 16 source sizes (`10`, `11`, `11.5`, `12`, `12.5`, `13`, `13.5`, `14`, `15`, `16`, `17`, `18`, `20`, `22`, `24`, `26` px) appear; the previous `10.5`, `14.5`, `19` and `inherit` rows are removed.
- **Radii**: only `0`, `3`, `4`, `6`, `8`, `12`, `999` px and `50%`; the previous `2px`, `20px` and directional `0 4px 4px 0` values are removed.
- **Shadows**: only `0 1px 2px #2421240D`, `0 16px 48px rgb(0 0 0 / 20%)`, `0 20px 50px #24212433`, `inset 0 0 0 1px var(--wine)`, `inset 0 0 0 3px white` and `none`; the previous non-system focus shadow is removed.
- **Motion**: the artboard declares no transition, animation or keyframe; a reduced-motion guard is kept for any future motion. State feedback is static hover/focus/pressed styling.
- **Artboard discipline**: one self-contained file, inline CSS only, system fonts, 1440 px artboard, no external URL, no image and no script dependency.
