# Luson visual system

Synced on 2026-11-23 from **all 17 stylesheets** under `apps/web/src` (3 313 lines), re-measuring the file set the 2026-11-22 sync covered. Read-only: no project source was modified. This is not a proposed starter: every value below exists in the sources.

The 2026-11-23 re-sync ran because `style.css` had grown after the metrics work (`c5cf787`, `4458805`, `064c21d`). Result: **the token layer did not change again.** The 6 custom properties, the 69 color representations, the 16 type sizes, the 10 radii and the 10 shadows are the same sets. `system.html` needed no change for the same reason.

The 2026-11-22 re-sync ran because `style.css` had grown after the Caja work. Result: **the token layer did not change.** The six custom properties, the 16 type sizes plus `inherit`, the 10 radii and the 10 shadows are the same set, and no color was added or removed — 67 hex values plus 2 `rgb()` forms, the same 69 representations as before. Occurrence counts moved, the `.cash-*` block appeared and is documented under Component rules, and every delta is recorded in *Delta since the 2026-11-20 sync* below.

What this sync added over the previous file: the 15 section stylesheets that grew after that sync (`stock-entry.css`, `catalog-prices.css`, `point-of-sale.css`, `closings.css`, `stock-adjustments.css`, `administration.css`, `password.css`, `transfer-actions|approved|cancellation|detail|dispatch|receipt|received|transit.css`, `TransferUnifiedReconciliation.css`), the color representations of those 15 files (69 distinct now, 35 of them in `style.css` alone), the `#0000` transparent border, the 11.5 / 12.5 / 13.5 px sizes, the `kbd` component, the sticky rail and sticky action bar, and the pressed-state `inset` shadows. No value was removed. `TransferUnifiedReconciliation.css` is one line of a single import-level rule and contributes no token.

## Sources read

| File | Lines | What it carries |
|---|---|---|
| `apps/web/src/style.css` | 1 310 | `:root` tokens, base controls, shell (sidebar, top bar, main padding), tables, pager, kind/supplier steps, metrics band and the sold-by-kind block, the `.cash-*` cash workspace and ledger, modals and backdrops, mobile shell |
| `apps/web/src/stock-entry.css` | 186 | the Ingresos screen: panels, supplier choices, kind step, bounded grouped catalogue, stock table, totals bar, history, reversal and detail dialogs, three breakpoints |
| `apps/web/src/shared/catalog-prices.css` | 279 | catálogo del almacén (precios, baterías, otros productos y proveedores): panel, kind tabs, filters, dense table, drawer bodies, chips |
| `apps/web/src/shared/ui/overlay.css` | 66 | shared overlay primitives: backdrop, lateral drawer, centred confirmation modal, entry motion with reduced-motion guard |
| `apps/web/src/point-of-sale.css` | 160 | sale workspace: `1fr + 380px` layout, sticky cart, line controls, payments |
| `apps/web/src/closings.css` | 302 | settlement workspace: `1fr + 380px` layout, sticky table head, sticky action bar, `kbd` legend, outside/changed row markers, the motive column of the acta |
| `apps/web/src/stock-adjustments.css` | 84 | adjustment screen: panels, totals, dialog |
| `apps/web/src/administration.css` | 57 | account administration panels and table |
| `apps/web/src/password.css` | 10 | password form card |
| `apps/web/src/transfer-actions.css` | 50 | pending action summary: warm notice palette, category list, icon tile |
| `apps/web/src/transfer-approved.css` | 151 | approved transfer detail: soft table head, approved pill |
| `apps/web/src/transfer-cancellation.css` | 14 | cancellation notice |
| `apps/web/src/transfer-detail.css` | 316 | transfer detail panels and status list |
| `apps/web/src/transfer-dispatch.css` | 73 | dispatch panel |
| `apps/web/src/transfer-receipt.css` | 205 | receipt modal, matched/different preview cells, step block, footer |
| `apps/web/src/transfer-received.css` | 132 | received detail, matched/difference cells, table foot, skeleton |
| `apps/web/src/transfer-transit.css` | 146 | transit detail and in-transit pill |
| `apps/web/src/TransferUnifiedReconciliation.css` | 1 | one import-level rule; contributes no token |
| `apps/web/src/metrics-consolidated.css` | 112 | the warehouse's consolidated metrics screen: read-only pill, period bar, one card per branch with a four-figure seam band, the idle branch, the expanded detail |
| `apps/web/src/warranty-cases.css` | 179 | the branch's warranty tray: phase tabs, list, detail, the monospace document code, the timeline and its pill family |
| `apps/web/src/warehouse-warranty.css` | 69 | the warehouse warranty desk: four pressable figures on a 1px seam, crossings, the used-stock table |

No Tailwind `@theme` block, no `tailwind.config.*`, no token file and no component-library folder exist: `style.css` only does `@import "tailwindcss"` and then writes plain CSS. The eight custom properties below are the whole declared token layer.

## Delta since the 2026-11-22 sync

Measured on 2026-11-23 with the same extraction as the previous delta: every `#hex`, every `rgb()`, every `font-size`, every `border-radius` and every `box-shadow` from `apps/web/src/*.css`.

| Group | 2026-11-22 | 2026-11-23 | Token set |
| --- | --- | --- | --- |
| Sources | 17 files, 3 293 lines | 17 files, 3 313 lines | unchanged |
| Colors | 69 representations | 69 representations | **unchanged** |
| Type sizes | 16 sizes + `inherit` | the same 16 sizes + `inherit` | **unchanged** |
| Radii | `0`, `2`, `3`, `4`, `6`, `8`, `12`, `20`, `999px`, `50%` | the same 10 values | **unchanged** |
| Shadows | 10 values | the same 10 values | **unchanged** |
| Custom properties | 6 | the same 6 | **unchanged** |

The only file that moved is `style.css` (+19/−2): the metrics screen's sold-by-kind block — `.metrics-today-line`, `.metrics-today-note`, `.metrics-bottom-left`, `.metrics-sold`, `.metrics-sold-total`, plus one narrow-screen override. Every length and colour in it is built from values already tabulated below (`18px`, `11px`, `26px`, `22px`, `10px`, `6px`, `2px`, `var(--muted)`, `var(--border)`), which is why no token had to be added. No `.sold-*` or `.sales-*` selector exists: the block is named `metrics-*`.

## Delta since the 2026-11-20 sync

Measured on 2026-11-22 by extracting every `#hex`, every `rgb()`, every `font-size`, every `border-radius`, every `box-shadow` and every `padding`/`gap`/`margin` length from `apps/web/src/*.css`, then comparing the sets with the tables above.

| Group | Before (2026-11-20) | Now (2026-11-22) | Token set |
| --- | --- | --- | --- |
| Sources | 16 stylesheets, 3 191 lines | 17 files, 3 293 lines | unchanged |
| Colors | 69 representations, 359 occurrences | 69 representations (67 hex, 2 `rgb()`), 367 occurrences | **unchanged** |
| Type sizes | 16 sizes + `inherit` | the same 16 sizes + `inherit` | **unchanged** |
| Radii | `0`, `2`, `3`, `4`, `6`, `8`, `12`, `20`, `999px`, `50%` | the same 10 values | **unchanged** |
| Shadows | 10 values | the same 10 values | **unchanged** |
| Spacing | 21 scale steps | the same 21 steps | **unchanged** |

The three files that grew are `style.css` (+23 lines: the `.cash-*` cash workspace and ledger), `stock-entry.css` (+57: the bounded grouped ingress catalogue) and `closings.css` (+22: the motive of an expense in the acta). Everything they added is built from the values already in the tables above, which is why no token had to be added. Two measurements worth naming: `13.5px` now appears once (`.stock-kind-choice strong`, style.css:117) instead of twice, and `border-radius: 12px` now appears three times (`style.css:44`, `style.css:384`, `TransferUnifiedReconciliation.css:1`).

## Colors

**69 distinct representations**: 67 hex values (including the `#0000` transparent keyword) plus 2 `rgb()` forms. Eight are declared as custom properties; the rest are literal (documented here with an alias). `#fff` and the `white` keyword are recorded as `#FFFFFF`; hex case is normalized to upper case; alpha suffixes are kept exactly as written.

### Custom properties declared in the source

Six live in the `:root` block of `apps/web/src/style.css` (lines 8–13) and are the visual token layer. Two more, local to the settlement workspace, were declared in `closings.css:14`. Those eight are every custom property the stylesheets declare.

| Token | Value | Source | Used for |
|---|---|---|---|
| `--wine` | `#7A1F3D` | `apps/web/src/style.css` | primary action, active navigation, focus ring, selected state |
| `--hover` | `#5B162D` | `apps/web/src/style.css` | primary hover only |
| `--tint` | `#F5E8ED` | `apps/web/src/style.css` | contextual and selected backgrounds, chips, notices |
| `--page` | `#F8F6F4` | `apps/web/src/style.css` | canvas, table head, quiet surfaces |
| `--border` | `#DED7DA` | `apps/web/src/style.css` | decorative dividers, panel edges |
| `--muted` | `#6B6267` | `apps/web/src/style.css` | secondary text, labels, quiet marks |
| `--closing-sticky-top` | `72px` | `apps/web/src/closings.css:14` | the settlement rail's stick point under the 56px bar |
| `--closing-bar-room` | `96px`, redeclared `140px` in the mobile query | `apps/web/src/closings.css:14` | the room the sticky action bar reserves so it never covers a row |

### Custom property referenced but never declared

`apps/web/src/warehouse-warranty.css:21` and `:33` use `var(--ink)`, and no stylesheet declares `--ink`. It is the one dangling reference in the tree: the two rules silently inherit instead of painting `#242124`. Recorded as a project defect, not as a token; an artboard must write the literal `#242124`, never `var(--ink)`. See *Defects found*.

### Literal values (documentation aliases, not custom properties)

The table below holds every color representation the sources write out literally, including the six values above (they are repeated as literals across the section stylesheets) and the `transparent` keyword. The alias is documentation only; the value is the token. Ordered by occurrence count.

| Alias | Literal value | Occurrences | First source | Usage (first selector) | Also in |
|---|---|---|---|---|---|
| `ink` | `#242124` | 43 | `apps/web/src/style.css:5` | `:root` | style.css (16), point-of-sale.css (6), closings.css (5), stock-entry.css (3) |
| `muted` | `#6B6267` | 32 | `apps/web/src/style.css:13` | `:root` | transfer-detail.css (9), transfer-received.css (8), transfer-approved.css (6), transfer-transit.css (6) |
| `reject-ink` | `#991515` | 30 | `apps/web/src/style.css:619` | `.transfer-decision .transfer-reject` | closings.css (13), style.css (5), transfer-detail.css (5), transfer-cancellation.css (3) |
| `border` | `#DED7DA` | 23 | `apps/web/src/style.css:12` | `:root` | transfer-detail.css (7), transfer-received.css (6), transfer-approved.css (4), transfer-transit.css (4) |
| `wine` | `#7A1F3D` | 17 | `apps/web/src/style.css:8` | `:root` | transfer-actions.css (5), transfer-detail.css (4), transfer-received.css (4), transfer-dispatch.css (2) |
| `surface` | `#FFFFFF` | 17 | `apps/web/src/shared/catalog-prices.css:9` | `.catalog-panel` | point-of-sale.css (4), catalog-prices.css (3), stock-entry.css (3), administration.css (3) |
| `received-ink` | `#047857` | 16 | `apps/web/src/style.css:465` | `.pending-list .pending-status.status-received` | style.css (6), point-of-sale.css (4), closings.css (4), stock-adjustments.css (2) |
| `soft-shadow` | `#2421240D` | 14 | `apps/web/src/style.css:44` | `.login-card` | style.css (7), point-of-sale.css (2), catalog-prices.css (1), stock-entry.css (1) |
| `shortage-border` | `#FFDAD6` | 13 | `apps/web/src/style.css:565` | `.receipt-discrepancy.shortage` | closings.css (6), style.css (4), point-of-sale.css (2), stock-adjustments.css (1) |
| `shortage-bg` | `#FFF0F0` | 12 | `apps/web/src/style.css:565` | `.receipt-discrepancy.shortage` | closings.css (5), style.css (4), point-of-sale.css (2), stock-adjustments.css (1) |
| `warning-border` | `#E8CF86` | 10 | `apps/web/src/style.css:566` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | style.css (6), closings.css (4) |
| `page` | `#F8F6F4` | 10 | `apps/web/src/style.css:6` | `:root` | transfer-detail.css (5), transfer-dispatch.css (3), style.css (2) |
| `warning-bg` | `#FFFBEF` | 10 | `apps/web/src/style.css:566` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | style.css (6), closings.css (3), transfer-receipt.css (1) |
| `warning-ink` | `#805400` | 8 | `apps/web/src/style.css:566` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | style.css (5), closings.css (3) |
| `received-bg` | `#ECFDF5` | 8 | `apps/web/src/style.css:465` | `.pending-list .pending-status.status-received` | style.css (3), point-of-sale.css (3), closings.css (1), stock-adjustments.css (1) |
| `received-border` | `#A7F3D0` | 7 | `apps/web/src/style.css:465` | `.pending-list .pending-status.status-received` | point-of-sale.css (3), style.css (2), closings.css (1), stock-adjustments.css (1) |
| `action-alert` | `#BA1A1A` | 7 | `apps/web/src/style.css:66` | `.transfer-action-badge` | style.css (7) |
| `reject-border` | `#CCAAAA` | 7 | `apps/web/src/style.css:619` | `.transfer-decision .transfer-reject` | closings.css (4), style.css (3) |
| `approved-border` | `#D9B3C1` | 4 | `apps/web/src/style.css:587` | `.transfer-outcome-metrics.approved dl:last-child` | style.css (2), closings.css (2) |
| `decision-backdrop` | `rgb(36 33 36 / 45%)` | 4 | `apps/web/src/style.css:621` | `.transfer-decision-backdrop` | style.css (3), stock-adjustments.css (1) |
| `disabled-ink` | `#595459` | 3 | `apps/web/src/style.css:803` | `.count-corrections button:disabled` | style.css (2), closings.css (1) |
| `disabled-bg` | `#EFEDEF` | 3 | `apps/web/src/style.css:803` | `.count-corrections button:disabled` | style.css (2), closings.css (1) |
| `tint` | `#F5E8ED` | 3 | `apps/web/src/style.css:10` | `:root` | style.css (2), transfer-approved.css (1) |
| `table-head-soft` | `#FCFAFB` | 3 | `apps/web/src/transfer-approved.css:76` | `.transfer-approved-products .transfer-detail-items th` | transfer-approved.css (1), transfer-received.css (1), transfer-transit.css (1) |
| `modal-footer-bg` | `#FDFBFC` | 3 | `apps/web/src/transfer-receipt.css:59` | `.transfer-receipt .transfer-receipt-modal > footer` | transfer-receipt.css (3) |
| `approved-ink` | `#22633B` | 2 | `apps/web/src/style.css:477` | `.pending-status.status-approved` | style.css (1), transfer-received.css (1) |
| `modal-shadow` | `#24212433` | 2 | `apps/web/src/style.css:384` | `.transfer-review` | style.css (1), stock-adjustments.css (1) |
| `received-difference-ink` | `#925400` | 2 | `apps/web/src/transfer-received.css:49` | `.received-difference` | transfer-received.css (2) |
| `receipt-difference-ink` | `#935600` | 2 | `apps/web/src/transfer-receipt.css:110` | `.receipt-preview-difference.different` | transfer-receipt.css (2) |
| `disabled-border` | `#AAA5AA` | 2 | `apps/web/src/style.css:803` | `.count-corrections button:disabled` | style.css (1), closings.css (1) |
| `approved-bg` | `#EDF7F0` | 2 | `apps/web/src/style.css:477` | `.pending-status.status-approved` | style.css (1), transfer-received.css (1) |
| `receipt-effect-bg` | `#F9F6F7` | 2 | `apps/web/src/transfer-receipt.css:111` | `.receipt-preview-effect` | transfer-receipt.css (2) |
| `decision-shadow` | `rgb(0 0 0 / 20%)` | 2 | `apps/web/src/style.css:622` | `.transfer-decision-modal` | style.css (2) |
| `transparent` | `#0000` | 1 | `apps/web/src/shared/catalog-prices.css:19` | `.catalog-kinds button` | catalog-prices.css (1) |
| `restitution-ink` | `#065F46` | 1 | `apps/web/src/style.css:733` | `.transfer-restitutions .restitution-closed` | style.css (1) |
| `receipt-matched-ink` | `#08745A` | 1 | `apps/web/src/transfer-receipt.css:109` | `.receipt-preview-difference.matched` | transfer-receipt.css (1) |
| `received-matched-ink` | `#22763B` | 1 | `apps/web/src/transfer-received.css:50` | `.received-matched` | transfer-received.css (1) |
| `history-positive` | `#23815A` | 1 | `apps/web/src/style.css:593` | `.transfer-history li::before` | style.css (1) |
| `creation-backdrop` | `#24212466` | 1 | `apps/web/src/style.css:302` | `.transfer-creation .creation-dialog-backdrop` | style.css (1) |
| `review-backdrop` | `#24212473` | 1 | `apps/web/src/style.css:383` | `.review-backdrop` | style.css (1) |
| `modal-ink` | `#272327` | 1 | `apps/web/src/transfer-receipt.css:6` | `.transfer-receipt .transfer-receipt-modal` | transfer-receipt.css (1) |
| `hover` | `#5B162D` | 1 | `apps/web/src/style.css:9` | `:root` | style.css (1) |
| `transit-ink` | `#624A53` | 1 | `apps/web/src/transfer-transit.css:42` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | transfer-transit.css (1) |
| `action-categories-ink` | `#6D5733` | 1 | `apps/web/src/transfer-actions.css:26` | `.transfer-action-categories li` | transfer-actions.css (1) |
| `action-summary-icon-ink` | `#91621E` | 1 | `apps/web/src/transfer-actions.css:21` | `.transfer-action-summary-icon` | transfer-actions.css (1) |
| `alert-ink` | `#9B2424` | 1 | `apps/web/src/transfer-receipt.css:180` | `.receipt-capture [role="alert"]` | transfer-receipt.css (1) |
| `restitution-border` | `#A7D9C3` | 1 | `apps/web/src/style.css:733` | `.transfer-restitutions .restitution-closed` | style.css (1) |
| `receipt-matched-border` | `#A7EFD4` | 1 | `apps/web/src/transfer-receipt.css:109` | `.receipt-preview-difference.matched` | transfer-receipt.css (1) |
| `received-detail-border` | `#BDE2C4` | 1 | `apps/web/src/transfer-received.css:33` | `.transfer-received-detail .pending-status.status-received` | transfer-received.css (1) |
| `action-summary-accent` | `#C38E32` | 1 | `apps/web/src/transfer-actions.css:6` | `.transfer-pending > .transfer-action-summary` | transfer-actions.css (1) |
| `receipt-step-border` | `#D9BCC6` | 1 | `apps/web/src/transfer-receipt.css:34` | `.transfer-receipt-step` | transfer-receipt.css (1) |
| `transit-border` | `#DDBCC7` | 1 | `apps/web/src/transfer-transit.css:39` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | transfer-transit.css (1) |
| `approved-pill-border` | `#E7C6D2` | 1 | `apps/web/src/transfer-approved.css:39` | `.transfer-approved-detail .transfer-approved-heading .pending-status.status-approved` | transfer-approved.css (1) |
| `action-summary-border` | `#E7D6B7` | 1 | `apps/web/src/transfer-actions.css:5` | `.transfer-pending > .transfer-action-summary` | transfer-actions.css (1) |
| `action-categories-border` | `#E9DDC9` | 1 | `apps/web/src/transfer-actions.css:26` | `.transfer-action-categories li` | transfer-actions.css (1) |
| `receipt-difference-border` | `#EFD18B` | 1 | `apps/web/src/transfer-receipt.css:110` | `.receipt-preview-difference.different` | transfer-receipt.css (1) |
| `receipt-matched-bg` | `#EFFCF6` | 1 | `apps/web/src/transfer-receipt.css:109` | `.receipt-preview-difference.matched` | transfer-receipt.css (1) |
| `skeleton-bg` | `#F2EEF0` | 1 | `apps/web/src/transfer-received.css:60` | `.received-skeleton > span` | transfer-received.css (1) |
| `transit-bg` | `#F4ECEF` | 1 | `apps/web/src/transfer-transit.css:41` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | transfer-transit.css (1) |
| `notice-overlay` | `#F5E8ED99` | 1 | `apps/web/src/style.css:55` | `.login-notice` | style.css (1) |
| `receipt-step-bg` | `#F5EDEF` | 1 | `apps/web/src/transfer-receipt.css:36` | `.transfer-receipt-step` | transfer-receipt.css (1) |
| `closing-outside-bg` | `#F5F1F3` | 1 | `apps/web/src/closings.css:101` | `.closing-table tr.outside td` | closings.css (1) |
| `action-summary-icon-bg` | `#F7EBD4` | 1 | `apps/web/src/transfer-actions.css:21` | `.transfer-action-summary-icon` | transfer-actions.css (1) |
| `variant-overlay` | `#F8F6F466` | 1 | `apps/web/src/style.css:200` | `.variant` | style.css (1) |
| `table-foot-bg` | `#FAF7F8` | 1 | `apps/web/src/transfer-received.css:46` | `.received-table tfoot` | transfer-received.css (1) |
| `action-summary-bg` | `#FFF9EF` | 1 | `apps/web/src/transfer-actions.css:8` | `.transfer-pending > .transfer-action-summary` | transfer-actions.css (1) |
| `received-discrepant-bg` | `#FFFDF5` | 1 | `apps/web/src/transfer-received.css:47` | `.received-table .received-discrepant` | transfer-received.css (1) |
| `receipt-discrepant-bg` | `#FFFDF7` | 1 | `apps/web/src/transfer-receipt.css:98` | `.receipt-preview-table .receipt-preview-discrepant` | transfer-receipt.css (1) |
| `action-categories-bg` | `#FFFDFA` | 1 | `apps/web/src/transfer-actions.css:26` | `.transfer-action-categories li` | transfer-actions.css (1) |

### Contrast facts (measured on the tokens above)

| Pair | Ratio | Reading |
|---|---|---|
| `ink` on `surface` | 15.9:1 | body text |
| `muted` on `surface` | 5.89:1 | secondary text, passes AA |
| `muted` on `page` | 5.46:1 | quiet labels on canvas |
| `muted` on `tint` | 4.95:1 | quiet labels on selected surfaces, passes AA |
| `wine` on `surface` | 10.0:1 | primary text, active nav |
| `surface` on `wine` | 10.0:1 | primary button label |
| `approved-ink` on `approved-bg` | 6.57:1 | Aplicado tag |
| `disabled-ink` on `disabled-bg` | 6.36:1 | disabled label |
| `warning-ink` on `warning-bg` | 6.37:1 | excess/difference note |
| `received-ink` on `received-bg` | 5.21:1 | received status |
| `reject-ink` on `surface` | 8.49:1 | destructive action |
| `border` on `surface` | 1.35:1 | decorative divider only, never a control boundary |
| `disabled-border` on `disabled-bg` | 2.08:1 | disabled control outline, exempt from 1.4.11 |

## Typography

**Two families** since 2026-12-04. The body family is declared once: `Inter, sans-serif` (`apps/web/src/style.css:4`). The app ships Inter as local files of `@fontsource/inter` (`apps/web/package.json:15`) — the bundle contains its `.woff` files, so the product never asks a CDN for a glyph. The second is a **monospace stack**, `ui-monospace, SFMono-Regular, Menlo, monospace`, which marks a document code a person reads or dictates: `.warranty-open` (`warranty-cases.css:57`) and `.warranty-doc` (`warranty-cases.css:72`, 12.5px/600, wine). It is a system stack, so it downloads nothing; a code is never set in Inter, because `0` and `O` must not be confusable. Textarea and `kbd` rules only ever say `font-family: inherit`.

An artboard is one self-contained file that may not reference those files, so it falls back to the declared generics `sans-serif` and `monospace`: it renders a different face and its measured text widths are approximate, which is why no artboard claims to reproduce the product's exact metrics.

Base size `14px` on `:root`. **16 numeric sizes plus `inherit`** appear:

| Size | Occurrences | Role in the product | Source example |
|---|---|---|---|
| `10px` | 9 | mobile badge, table cell label | `.bottom-nav .transfer-action-badge` (style.css:73) |
| `11px` | 98 | captions, table heads, tags, meta, the evidence link | `small`, `th` (style.css:28, 141) |
| `11.5px` | 1 | kind chip | `.stock-chip` (style.css:129) |
| `12px` | 160 | labels, secondary body, nav, cash meta | `.side-nav a` (style.css:65), `.cash-motive-note` (style.css:1156) |
| `12.5px` | 1 table entry, 5 uses | kind explanation line, a document code, the warranty reason and note | `.stock-kind-line` (style.css:125), `.warranty-doc` (warranty-cases.css:72) |
| `13px` | 84 | body, inputs, table cells, the cash table | `table`, `.search-field input` (style.css:140, 99), `.cash-table` (style.css:1141) |
| `13.5px` | 1 | kind choice title | `.stock-kind-choice strong` (style.css:117) |
| `14px` | 18 | root size, compact headings | `:root` (style.css:7) |
| `15px` | 4 | dialog sub-headings | `.count-corrections h5` (style.css:791) |
| `16px` | 19 | panel headings, receipt values | `.variant-bottom b` (style.css:209) |
| `17px` | 4 | pending heading, price | `.transfer-pending h2`, `.pos-price` (style.css:434) |
| `18px` | 12 | brand, top bar, panel h2 | `.app-header > strong` (style.css:81) |
| `20px` | 14 | mobile h1, totals | `.stock-totals dd` (stock-entry.css:40) |
| `22px` | 17 | page h1, dialog h2 | `h1` (style.css:86) |
| `24px` | 12 | login h1, detail total | `.transfer-receipt-overview dd` (style.css:584) |
| `26px` | 3 | the figure a measuring screen leads with | `.metrics-amount`, `.cash-band-value.cash-lead` (style.css:985), `.warranty-desk-figure-value` (warehouse-warranty.css:21) |
| `inherit` | 1 | receipt cell note | `.receipt-preview-table small` (transfer-receipt.css:103) |

Weights: `400` (14), `500` (13), `600` (125), `700` (30).

Line heights: 15 values — fixed `14px`, `16px`, `18px`, `19px`, `20px`, `22px`, `24px`, `32px`, plus ratios `1`, `1.3`, `1.35`, `1.4`, `1.5`, `1.55`, `1.6`. Dense rows use the fixed 16/18 px values; prose uses 1.5–1.6.

Letter spacing: **9 values** — `0`, `-.01em` (the 15px `h3` of a consolidated branch card, `metrics-consolidated.css:12`), `-.015em` (`h1`), `-.02em` (amounts, mobile h1), `-.025em` (login h1), `.03em` (table heads), `.04em` (uppercase labels), `.06em`, `.08em`.

Numerals: `font-variant-numeric: tabular-nums` on every quantity, unit total, price, date and metrics figure (`td:nth-child(n+5)`, `.stock-totals dd`, `.metrics-amount`, `.closing-*`).

## Spacing

**29 distinct positive lengths** appear in `padding`, `gap` and `margin`; 21 of them form the reusable scale below, the rest are one-off optical offsets listed after it. This is a selected scale, not every positional value in source.

| Value | Occurrences | Source example |
|---|---|---|
| `1px` | 5 | `.metrics-band { gap:1px }` — the hairline seam between joined cells (style.css:969) |
| `2px` | 38 | `.transfer-action-badge` padding `2px 6px` (style.css:66) |
| `3px` | 9 | `.stock-chip` padding `3px 10px` (style.css:128) |
| `4px` | 110 | `.side-nav` gap (style.css:64), `.sidebar .brand` padding (style.css:62) |
| `5px` | 4 | `.page-controls button` padding (style.css:154) |
| `6px` | 96 | `.page-controls` gap; `.login-intro h1` margin-bottom (style.css:152, 46) |
| `7px` | 8 | `.filter-pair select` padding (style.css:101) |
| `8px` | 207 | `button` gap and vertical padding (style.css:20) |
| `9px` | 4 | `.purchase-kind button` padding `9px 16px` (style.css:889) |
| `10px` | 104 | `.brand` gap; `.login-card input` padding `10px 14px` (style.css:32, 50) |
| `12px` | 280 | `button` horizontal padding (style.css:20), `.sidebar` padding (style.css:61), `.stock-entry-panel` gap (stock-entry.css:9) |
| `14px` | 43 | `.login-notice` padding; `.stock-kind-choice` padding `14px 16px` (style.css:56, 113) |
| `16px` | 236 | `.inventory-main` gap (style.css:83), panel padding on narrow screens (stock-entry.css:53) |
| `18px` | 13 | `.metrics-band-cell` padding `16px 18px` (style.css:972) |
| `20px` | 48 | `.pending-summary` padding (style.css:489), `.login-footer` padding `20px 32px` (style.css:58) |
| `22px` | 1 | `.transfer-action-summary` padding `20px 22px` (transfer-actions.css:5) |
| `24px` | 61 | `.inventory-heading` padding (style.css:84), `.stock-entry-panel` padding (stock-entry.css:9) |
| `28px` | 1 | `.login-submit` margin-top (style.css:57) |
| `32px` | 5 | `.login-header` padding `24px 32px` (style.css:36) |
| `40px` | 2 | `.login-card` padding; `.inventory-main` left padding (style.css:44, 83) |
| `48px` | 1 | `.login-main` padding `48px 16px` (style.css:47) |

One-off offsets that are not scale steps: `11px` (`.current-page` padding), `36px` (search icon inset), `42px` (password eye inset), `50px` (action category indent), `54px` (cart remove clearance), `80px` (main top padding under the 56px fixed bar), `112px` and `140px` (mobile bottom-nav clearance), and the negative `-1px`, `-8px`, `-16px` overlaps (`sr-only`, expanded detail row, pending origin).

Compound paddings are combinations of the scale: `5px 12px`, `7px 11px`, `8px 12px`, `10px 12px`, `10px 14px`, `12px 16px`, `14px 16px`, `16px 18px`, `20px 22px`, `20px 24px`, `24px 32px`, `16px 18px 14px`.

## Radius

| Value | Occurrences | Source example |
|---|---|---|
| `0` | 16 | `.side-nav a, .side-nav button` — navigation strips meet square (style.css:65) |
| `2px` | 1 | `.received-original > summary:focus-visible` (transfer-received.css:91) |
| `3px` | 17 | `.polarity`, `.badge`, `.tag` chips (style.css:146, 149). Also `warranty-cases.css:57` on a **button**, where the product otherwise uses 4px: recorded as an inconsistency, not a token |
| `4px` | 85 | `button`, `input`, `.results` (style.css:20, 24, 138), `.stock-entry-panel` (stock-entry.css:9) |
| `6px` | 26 | `.stock-kind-line`, `.transfer-decision-modal`, dialog bodies (style.css:124, 622) |
| `8px` | 41 | `.login-intro .logo` (style.css:46), mobile cards and panel radius (stock-entry.css:53, 67), `.closing-balances` cells (closings.css:184) |
| `12px` | 3 | `.login-card` (style.css:44), `.transfer-review` (style.css:384), `.unified-modal` (TransferUnifiedReconciliation.css:1) |
| `20px` | 4 | `.pending-status` pills in the approved detail (transfer-approved.css:40) |
| `999px` | 8 | `.transfer-action-badge`, `.stock-chip` — pills (style.css:66, 128) |
| `50%` | 6 | `i` history marker, `.stock-kind-dot` (style.css:42, 120) |

## Shadows

| Value | Occurrences | Source |
|---|---|---|
| `0 1px 2px #2421240d` | 13 | `.login-card`, `.product-card`, `.stock-entry-panel`, `.catalog-panel`, `.closing-*` panels |
| `inset 0 0 0 1px var(--wine)` | 3 | pressed supplier/kind choice (style.css:116) |
| `inset 2px 0 0 var(--wine)` | 2 | `.catalog-row[aria-expanded="true"]` (catalog-prices.css:40) |
| `inset 3px 0 0 var(--wine)` | 1 | `.closing-table tr.outside td:first-child` (closings.css:102) |
| `inset 3px 0 0 #E8CF86` | 1 | `.closing-table tr.changed td:first-child` (closings.css:70) |
| `inset 0 0 0 3px white` | 1 | the white ring of a pressed kind dot (style.css:123) |
| `0 20px 50px #24212433` | 3 | `.transfer-review` (style.css:384), `.unified-modal` (TransferUnifiedReconciliation.css:1) |
| `0 16px 48px rgb(0 0 0 / 20%)` | 2 | `.transfer-decision-modal` (style.css:622) |
| `0 -2px 10px #2421240D` | 1 | `.closing-bar` sticky action bar (closings.css:148) |
| `inset 0 0 0 2px var(--wine)` | 1 | `.warranty-desk-figure[aria-pressed="true"]` — the warehouse desk's pressed figure, a heavier ring than the 1px choice ring because the whole cell is the control (warehouse-warranty.css:17) |
| `0 0 0 3px var(--tint)` | 1 | `.warranty-timeline li[data-kind="release"]::before` — a tint halo around the release marker, the only outward ring in the product (warranty-cases.css:98) |
| `none` | 1 | reset on a nested cell inside an elevated surface (style.css:412) |

**12 values plus the `none` reset.** The two new rings are both selections of a whole cell rather than a control inside a row: the pressed desk figure needs more weight than the 1px choice ring, and the release marker needs to read as the moment the case left the building.

## Layout and breakpoints

| Constant | Value | Source |
|---|---|---|
| Sidebar width | `240px`, fixed, white | `.sidebar` (style.css:61) |
| Top bar height | `56px`, fixed, white | `.app-header` (style.css:79) |
| Main desktop padding | `80px 24px 24px 40px` | `.inventory-main` (style.css:83) |
| Content max width | `1600px` (stock and catalogue), `1400px` (transfer creation) | `.stock-entry` (stock-entry.css:3), `.catalog-prices` (catalog-prices.css:4), `.transfer-creation` (style.css:244) |
| Workspace split | `minmax(0,1fr) 380px` (POS cart, closing rail), `360px` (closing decision) | `.pos-layout` (point-of-sale.css:9), `.closing-layout` (closings.css:43, 228) |
| Panel padding | `24px` desktop, `16px` at `767px` | `.stock-entry-panel` (stock-entry.css:9, 53) |
| Control target | `44px` minimum on interactive controls | `button` (style.css:20), `.stock-add` (stock-entry.css:28), `.closing-bar-action button` (closings.css:155) |
| Dense row height | `40px` head, `44px` body | `th`, `td` (style.css:141–143) |
| Mobile shell | `390px` max width, bottom nav `64px`, `112px` / `140px` clearance | `.warehouse`, `.bottom-nav` (style.css:161, 217), third mobile destination (stock-entry.css:59–61) |
| Breakpoints | `1279`, `1150`, `1100`, `1050`, `1023`, `820`, `767`, `600`, `min-width:601`, `min-width:1050` | media queries across the 20 files; `767px` is the desktop→mobile shell switch. `1023px` is the consolidated branch band folding from four figures to two (`metrics-consolidated.css`), `min-width:1050px` is a transfer panel going two-column |
| Motion query | two guards: `prefers-reduced-motion: no-preference` (transfer-received.css:67) turns motion **on**; `prefers-reduced-motion: reduce` (`system.html`, warranty work) turns it **off** | both directions are handled, never only the opt-in |

## Component rules

- **Shell.** Fixed 240px white sidebar with the wine brand, 12px nav gap steps of 4px, the active destination as `tint` background with a 2px wine left marker, and an identity block on `page` at the bottom. 56px top bar with the screen name at 18px and the assigned location at 12px, `muted` label with `ink` value. Source: `.sidebar`, `.side-nav`, `.identity`, `.app-header` (style.css:61–82).
- **Page heading.** Uppercase `muted` 11px breadcrumb with `.04em`, `h1` 22px/600/`-.015em`, one 13px `muted` sentence under it. Source: `.stock-entry-heading` (stock-entry.css:4–7), `h1` (style.css:86).
- **Panel.** White, 1px `border`, 4px radius, `0 1px 2px #2421240d`, 24px padding, 16px gap; heading 18px/600 with a 12px `muted` line and a quiet `tag` on the right. Source: `.stock-entry-panel`, `.stock-panel-head` (stock-entry.css:9–12).
- **Primary action.** Wine fill, white 600 label, wine border, 4px radius; hover to `--hover`; the only filled control on a screen. Source: `.primary` (style.css:26–28).
- **Secondary action.** White fill, 1px boundary, ink label; hover to `tint`. Source: `button` (style.css:20–22).
- **Disabled action.** Source keeps `opacity:.72` on `.primary:disabled` and `muted` text on `button:disabled`; the count-corrections screen additionally defines a full disabled set (`disabled-bg #EFEDEF`, `disabled-ink #595459`, `disabled-border #AAA5AA`, style.css:803). Boards use that full set plus an adjacent reason line, because a disabled control cannot be focused to explain itself.
- **Focus.** `outline: 2px solid var(--wine); outline-offset: 3px` on every focusable element; on wine-filled controls the outline flips to white and sits inside the edge. Source: style.css:23, 358.
- **Field.** White, 1px boundary, 4px radius, 8px 12px padding; 44px minimum in operational forms; uppercase 11px/`.04em` label above. Source: `input` (style.css:24), `.stock-search` (stock-entry.css:18–19).
- **Tag vs chip.** `tag` = 4px 8px, 3px radius, `page` fill, 1px `border`, `muted` 11px, for neutral state (`Sin elegir`, `33 productos`, `1 ingreso`). `chip` = 3px 10px, 999px radius, `tint` fill, `wine` 11.5px/600, for the document's own context (supplier, kind). Source: `.stock-tag` (stock-entry.css:14), `.stock-chip` (style.css:128).
- **Table.** Full width, `13px`, collapsed borders; 40px uppercase `muted` 11px head on `page`; 44px rows; 1px `border` bottom; numeric columns right-aligned with tabular numerals. Source: `table`, `th`, `td` (style.css:140–145), `.stock-table` (stock-entry.css:21–25).
- **Polarity mark.** 3px 7px, `page` fill, 1px `border`, 3px radius, 11px — a badge, not a control. Source: `.polarity` (style.css:146).
- **Pressed choice.** `aria-pressed="true"` keeps the white surface, adds a wine border and `inset 0 0 0 1px var(--wine)`, and colours the title wine; the kind dot fills wine with a 3px white inner ring. Source: `.stock-kind-choice[aria-pressed="true"]` (style.css:116, 122).
- **Totals.** A `dl` with uppercase 11px labels and 20px tabular values; the leading figure may reach 26px/700/`-.02em` (`metrics-amount`). Boards use 24px for the unit total. Source: `.stock-totals` (stock-entry.css:35–36), `.metrics-amount` (style.css:985).
- **Pager.** `page` strip with 11px `muted` range text, 12px controls and a wine current page. Source: `.pager`, `.current-page` (style.css:151, 156).
- **Sticky rails.** The right rail sticks under the bar (`top:72px`) or at `top:16px`; the action bar sticks to the bottom with `0 -2px 10px #2421240D`. Source: `.closing-rail` (closings.css:110), `.pos-cart` (point-of-sale.css:44), `.closing-bar` (closings.css:146–148).
- **Dialog.** Centered white panel, 6px radius, `0 16px 48px rgb(0 0 0 / 20%)`, 24px header/body padding, 20px 24px footer; backdrop `rgb(36 33 36 / 45%)`. Source: `.transfer-decision-modal`, `.transfer-decision-backdrop` (style.css:621–630).
- **Overlay primitives.** `useDialogFocus.ts` traps focus, closes on Escape and restores the trigger; `Drawer.tsx` and `ConfirmModal.tsx` mount the shared `overlay.css` backdrop (`rgb(36 33 36 / 45%)`). The drawer is full-height at `min(440px, 100%)` with a `border-left`, `0 20px 50px #24212433` and a `page` footer; the modal is a `min(400px, 100%)` centred panel at 6px radius and `0 16px 48px rgb(0 0 0 / 20%)`, with the danger action in `#991515`/`#FFF0F0`. At `767px` the drawer goes full width and the modal drops to 12/16px padding with actions stacked 100%; entry motion is disabled under reduced motion. Source: `shared/ui/overlay.css`, `Drawer.tsx`, `ConfirmModal.tsx`, `useDialogFocus.ts`.
- **Keyboard legend.** `kbd` = 11px, `2px 6px`, 3px radius, white fill, `border` edge with a `2px` bottom border, `muted` label. Source: `kbd` (closings.css:54–55).
- **Notices.** One quiet tint line (`.stock-kind-line`, 12.5px wine on tint, 6px radius) or the warm action summary (`#FFF9EF` fill, `#E7D6B7` edge, `#91621E` icon) — never a second full-width banner competing with the work. Source: style.css:124, transfer-actions.css:5–8.
- **Cash workspace.** `.cash-workspace` is a 16px flex column holding a 22px/700/`-.015em` `h1`, a 13px `muted` lede capped at 70ch with its `<strong>` in `ink`, and a 12px `muted` note. A `.cash-section-title` is 12px/600 `muted` uppercase-headed by `.04em` above the block it names. The period picker is a `.cash-period-field` grid (6px gap) whose `select` is `min-height:44px` and `min-width:240px`, with the live `.cash-provenance` pill beside it (7px `#047857` dot, tint fill, 999px radius). Source: style.css:1091–1117.
- **Cash figure band.** `.cash-band` is a four-column grid joined by the 1px `page` seam, each `.cash-band-cell` a white 16px 18px block with a 12px `muted` `dt` and a 22px/700/`-.02em` tabular `dd`; the leading cell reaches 26px. Direction is carried by color **and** sign: `.cash-out` `#BA1A1A`, `.cash-in` `#047857`, `.cash-lead` wine. A 12px `muted` `.cash-band-sub` sits 2px under the figure. Source: style.css:1117–1135.
- **Cash ledger.** `.cash-columns` is `minmax(0,1fr) minmax(0,372px)` with a 20px gap: the ledger panel on the left, the register form in a `.cash-rail` at the right. A `.cash-panel` is white with 1px `border`, 8px radius and the soft shadow; `.cash-table-wrap` scrolls horizontally so the table never crushes the columns. The table is 13px, 6px 8px head padding with the first and last cells flush to the panel edge, 10px 8px body rows, `.num` right-aligned with tabular numerals, `.cash-when` `muted` and non-wrapping, `.cash-motive-label` 600 with its 12px `muted` note under it, `.cash-author` 12px `muted`. Always give the table a `.cash-caption` (12px `muted`, left-aligned) that says what the ledger is: a nameless table is the failure mode here. Source: style.css:1136–1157.
- **Kind mark.** `.cash-kind` is a badge, not a control: `2px 6px`, 3px radius, 11px, and one warm pair per kind — gasto `#FFF0F0`/`#FFDAD6`/`#BA1A1A`, aporte `#ECFDF5`/`#A7F3D0`/`#047857`, recaudación `#FFFBEF`/`#E8CF86`/`#805400`, corrección `tint`/`#D9B3C1`/wine. The label is always written out; the color never carries the meaning alone. Source: style.css:1158–1166.
- **Cash form.** `.cash-form` is a 8px-gap grid; `label` is 12px/600 `muted` with `.04em`; `input`, `select` and `textarea` take the full width at `min-height:44px`, the textarea `min-height:64px` and vertical resize. The quiet inline action `.cash-fix` is `min-height:44px`, transparent until hover (`tint`), and drops its underline when disabled. Source: style.css:1167–1180.
- **Mobile shell.** At `767px` the sidebar and top bar disappear for a `390px` warehouse column with a sticky 12px 16px mobile header and a bottom nav; `Ingresos` becomes the third destination and the bar grows to `min-height:64px`. Source: style.css:161–220, stock-entry.css:59–61.
- **Table on narrow screens.** At `600px` the head is clipped to a screenreader-only element and each row becomes an 8px-radius card with `data-label` cells. Source: stock-entry.css:63–71, catalog-prices.css:108–122.
- **Seam band.** The product's newest measuring pattern, and the one to reuse: a `grid` of equal cells whose `gap: 1px` on a `--border` background **is** the divider, so no cell draws an edge of its own. Each cell is white with `16px 18px` or `16px 20px` padding, a 11–11.5px `muted` label above and a 22px/700/`-.02em` tabular figure below; the leading cell may reach `26px`. It folds from four columns to two at `1023px`. Rejected alternative: four separate cards, which read as four unrelated facts. Source: `.metrics-band` (style.css:969), `.consolidated-figures` (metrics-consolidated.css), `.warranty-desk-figures` (warehouse-warranty.css:11).
- **Pressable figure.** The seam band's cell becomes a control when the figure *is* the filter: `min-height: 44px`, hover to `page`, and `aria-pressed="true"` paints `tint` with `inset 0 0 0 2px var(--wine)`. The value turns wine only for the one figure that is the desk's business (`.hot`). The label, never the colour, says what the figure is. Source: `.warranty-desk-figure` (warehouse-warranty.css:14–24).
- **Read-only declaration.** A screen that cannot act says so once, in a pill, and then never paints an action: `.consolidated-readonly` is a white 999px pill with a `border` edge and 12px `muted` text, beside the `h1`. The absence of a primary button is the other half of the message. Source: metrics-consolidated.css:21–23.
- **Branch card.** The consolidated screen's unit: a white 8px-radius card with a `page` head (14px 20px, name + branch age), the seam band as its figures, a foot of secondary facts at 12.5px `muted` with their numbers in wine, and one detail button. A branch with nothing to read states words where the others state numbers (`.idle`), in 15px/600 `muted` — never a zero. Source: `.consolidated-branch*` (metrics-consolidated.css).
- **Work list and detail.** The warranty tray's shape: filter bar (phase tabs as 44px `aria-pressed` buttons + a labelled select) over a table, with the detail panel on the right in one column and stacked on narrow screens. The active row is `tint` with `inset 3px 0 0 var(--wine)` — the same marker `closings.css` uses for a row that needs the reader. Source: `.warranty-filters`, `.warranty-row.active`, `.warranty-detail` (warranty-cases.css:20–40, 55, 69).
- **Status pill family.** Four named pills, one per state, each a 999px chip at 11px/600: `quiet` (`page`/`muted`/`border`), `wine` (`tint`/`wine`), `ok` (`#ECFDF5`/`#047857`/`#A7F3D0`), `warn` (`#FFFBEF`/`#805400`/`#E8CF86`). Every one of them already existed elsewhere in the product; the tray only names the set. The label is always written. Source: `.warranty-pill` (warranty-cases.css:64–67).
- **Document code.** A code a person reads aloud or types (`C-2-000003`, `GAR-000123`) is set in the monospace stack at 12.5px/600 in wine, inside a 3px-radius white button when it is also the way in. Source: `.warranty-open`, `.warranty-doc` (warranty-cases.css:56–58, 72–73).
- **Timeline marker.** `.warranty-timeline` marks each fact with a 50% dot on a `border` line; the fact that closes the case (`[data-kind="release"]`) paints the dot wine and adds the `0 0 0 3px var(--tint)` halo. Source: warranty-cases.css:90–100.

## Design system sync — 2026-12-04

Sources read, all under `apps/web/src`: the same 17 files the 2026-11-23 sync covered plus `metrics-consolidated.css`, `warranty-cases.css` and `warehouse-warranty.css`. Extraction: every `#hex`, `rgb()`, `font-size`, `font-weight`, `font-family`, `border-radius`, `box-shadow`, `letter-spacing`, declared `--property`, `@media`, and every `padding`/`gap`/`margin` length, then a set comparison against the previous tables.

| Group | Count now | Delta |
| --- | --- | --- |
| Colors | 69 representations | 0 |
| Type sizes | 16 + `inherit` | 0 |
| Weights | 4 | 0 |
| Font families | 2 | +1 monospace |
| Radii | 10 | 0 |
| Spacing scale steps | 21 | 0 |
| Shadows | 12 + `none` | +2 |
| Letter spacing | 9 | +1 |
| Custom properties | 8 declared | +2 |
| Breakpoints | 10 | +2 |
| Reduced-motion guards | 2 | +1 |
| Component rules added | 9 | seam band, pressable figure, read-only pill, branch card, work list + detail, status pills, document code, timeline marker |

Not a proposed starter: every value was read from the sources. One defect reported (`var(--ink)`), no source file edited.

## Artboard self-check

### `design/libro-de-todo/` (2026-12-04)

Run on the three directions after they were written, by extracting every `#hex`, every `font-family`, every `font-size`, every `border-radius` and every `box-shadow` from the three files and comparing them with the tables above; then rendered in Chromium at 1440 and 390 px and read from the screenshots.

- **Colors**: exactly the system set, and identical in all three boards — `wine`, `hover`, `tint`, `page`, `border`, `muted`, `ink`, `surface`, `soft-shadow`, the three status pairs (`received-*`, `warning-*`, `reject-ink`/`shortage-*`). **Zero colours outside the tables.** The `#fff` shorthand was found in the three `:root` blocks and replaced with `#FFFFFF`, because the system records the surface as the literal, not the keyword.
- **Font family**: `sans-serif` on `body` (the declared generic, since an artboard may not load `@fontsource/inter`) and the new `ui-monospace, SFMono-Regular, Menlo, monospace` stack for document codes only. No downloaded font.
- **Type sizes**: `11`, `12`, `12.5`, `13`, `15`, `18`, `22` px. All in the 16-size scale.
- **Radii**: `3`, `4`, `6`, `8`, `999` px. All in the 10-value set.
- **Shadows**: `0 1px 2px #2421240D` (panel rest), `inset 3px 0 0 var(--wine)` (the open line in `01`), `inset 0 0 0 1px var(--wine)` (the pressed day in `02`). All source shadows.
- **`var(--ink)`**: the three boards **declare** `--ink: #242124` in their own `:root`, so their use of `var(--ink)` resolves. They deliberately do not copy the source's dangling reference: the defect recorded above is the source's, and a board that resolved to the inherited colour would have rendered the wrong weight silently.
- **Deviations found in the rendered screenshots and fixed before reporting**: (1) `Limpiar filtros`, `Abrir la venta` and `Abrir la transferencia` were painted with the browser's default grey — no `background`/`border` was set, so `border-radius` and `min-height` applied to a UA-default control. Fixed with the system's secondary button (white surface, `--muted` boundary, `tint` on hover, wine focus ring), and the boundary moved from `--border` (1.35:1, decorative only) to `--muted` as the component rules require. (2) `01` repeated the word «Hoy» nine times under every hour while the list header already said «Hoy en todas las sucursales» — the repeated day was removed and the hour took the 13px/600 `ink` weight, which also cut the row from 64 to 56 px. (3) `01`'s transfer detail showed a two-column table for three facts; it now carries a series column. (4) `02`'s sale detail omitted the guarantee number the product always prints with a sale.
- **Checked, clean**: no horizontal overflow at 1440 or 390 px in any of the three; every board keeps the identifier, the kind and the amount visible when the row stacks at narrow width.

### `design/ingresos-proveedor/` (previous)

Run on the three directions in `design/ingresos-proveedor/` after they were written, by extracting every `#hex`, every `font-family`, every `font-size`, every `border-radius` and every `box-shadow` from the three files and comparing them with the tables above. Results, as measured:

- **Colors**: exactly **14 aliases**, none outside the system, and identical in all three boards: `wine`, `hover`, `tint`, `page`, `border`, `muted`, `ink`, `surface`, `soft-shadow`, `disabled-bg`, `disabled-ink`, `disabled-border`, `approved-bg`, `approved-ink`. Two non-hex color syntaxes also appear and both are system values: the `transparent` keyword as a border color (recorded above as `transparent`), and `currentColor` on the decorative SVG icons, which inherits `ink` or `muted` from the text. No `white` keyword is used as a color; `#FFFFFF` is written as `surface`.
- **Font family**: one stack, `Inter, sans-serif`, declared once on `body` via the `font:` shorthand; `font-family: inherit` on `kbd` only, the same rule the source uses. No downloaded font.
- **Type sizes**: `11`, `11.5`, `12`, `13`, `13.5`, `14`, `16`, `18`, `20`, `22`, `24` px and `26` px in `03` only. All in the 16-size scale above.
- **Radii**: `3`, `4`, `8`, `999` px, plus the deliberate `0` on the state frames in `01` (the same square-edge choice the system records). All in the 10-value set.
- **Shadows**: `0 1px 2px #2421240D` in all three, `inset 0 0 0 1px var(--wine)` in `01` (pressed supplier/kind choice) and `inset 2px 0 0 var(--wine)` in `03` (the active search row). All three are source shadows.
- **Deviations found and fixed before reporting** (each one observed in a rendered screenshot, not assumed): `01` state E had a fixed 780 px height that cut off the confirm bar and the mobile nav — now auto height. `01` printed `Sin aplicar` twice (context strip and document chip) — the strip copy was dropped. `01` state B carried an invented detail line for the other product — replaced by its single real action. `02`'s remito header duplicated the document status field — removed, the panel chip states it once. `02`'s narrow state put the remito below the catalogue — reordered so the document context precedes the search, and the caption was corrected. Sidebar and bottom-nav destinations were anchors to fragments that do not exist — converted to buttons, and the mobile active marker moved from the top edge to `border-bottom` as `style.css:496` does. `03` clipped about 10 px of its history at 1440×1000 — the search panel lead and row padding were tightened until the whole screen fitted.
- **Colors, sizes, radii, shadows**: the two accessibility treatments this file records (`--muted` as the boundary of interactive controls, the full disabled token set) were in the boards from the first draft; no value outside the tables above was found in the final files.
