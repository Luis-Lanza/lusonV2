# Luson visual system
Synced on 2026-12-19 from **all 32 stylesheets** under `apps/web/src` (14 468 lines). Read-only: no project source was modified. This is not a proposed starter: every value below exists in the sources.
This sync fixes the stale source list: previous versions still named `apps/web/src/closings.css`, `apps/web/src/catalog-prices.css`, `apps/web/src/point-of-sale.css` and other root-level paths that moved into `apps/web/src/features/` and `apps/web/src/shared/`. Every source path below is now the real file on disk; the sync also re-scanned the current token layer, the new screens and the motion rules. The delta from the 2026-12-04 sync is recorded under *Design system sync — 2026-12-19*.
## Sources read
| File | Lines | What it carries |
|---|---:|---|
| `apps/web/src/features/admin/password.css` | 10 | password form card |
| `apps/web/src/features/closing/closings.css` | 1243 | settlement workspace, warehouse bandeja, branch decision screen, balances strip, tabs, corrections, catalogue drawer, expenses, compact material sheet, narrow 390–767 rules |
| `apps/web/src/features/closing/metrics-consolidated.css` | 112 | warehouse consolidated metrics: read-only pill, period bar, branch cards with seam band, idle branch, expanded detail |
| `apps/web/src/features/ledger/ledger.css` | 132 | warehouse read-only ledger: filter bar, chronological list, pager, problems and readonly pill |
| `apps/web/src/features/proformas/proformas.css` | 237 | proformas heading, panel, branch selection bands, quotation layout and right rail, monospace document code |
| `apps/web/src/features/stock/stock-adjustments.css` | 191 | adjustment screen, kind tabs, totals, capture table and dialog |
| `apps/web/src/features/stock/stock-entry.css` | 542 | Ingresos screen: panels, supplier and kind choices, bounded grouped catalogue, stock table, totals bar, history, reversal/detail dialogs, breakpoints |
| `apps/web/src/features/transfer/TransferUnifiedReconciliation.css` | 828 | unified transfer reconciliation: modal, review action, matched/different rows |
| `apps/web/src/features/transfer/transfer-acta.css` | 333 | transfer acta: waiting state, facts grid, actions, print stylesheet |
| `apps/web/src/features/transfer/transfer-actions.css` | 50 | pending action summary: warm notice palette, category list, icon tile |
| `apps/web/src/features/transfer/transfer-approved.css` | 158 | approved transfer detail: soft table head, approved pill |
| `apps/web/src/features/transfer/transfer-cancellation.css` | 376 | transfer cancellation flow panels and confirmations |
| `apps/web/src/features/transfer/transfer-creation-modal.css` | 587 | transfer creation modal: step choices, work area, catalog/cart columns, sticky feet, compact table heads |
| `apps/web/src/features/transfer/transfer-decision.css` | 413 | transfer decision screen: subject, route, choices, rejection and recovery states |
| `apps/web/src/features/transfer/transfer-detail.css` | 1524 | transfer detail panels, status list, route and evidence sections |
| `apps/web/src/features/transfer/transfer-dispatch.css` | 519 | dispatch panel, confirmation header, grouped operations |
| `apps/web/src/features/transfer/transfer-receipt.css` | 1051 | receipt modal, matched/different preview cells, step block, footer, capture |
| `apps/web/src/features/transfer/transfer-received.css` | 138 | received detail, matched/difference cells, table foot, skeleton |
| `apps/web/src/features/transfer/transfer-review.css` | 619 | transfer review step, summary groups, sticky footer and confirmation |
| `apps/web/src/features/transfer/transfer-transit.css` | 152 | transit detail and in-transit pill |
| `apps/web/src/features/transfer/warehouse-transfer-audit.css` | 892 | warehouse dispatch audit: read-only filters, list, date range and pager |
| `apps/web/src/features/warranty/warehouse-warranty.css` | 69 | warehouse warranty desk: four pressable figures on a 1px seam, crossings, used-stock table |
| `apps/web/src/features/warranty/warranty-cases.css` | 179 | branch warranty tray: phase tabs, list, detail, monospace document code, timeline and pill family |
| `apps/web/src/features/wholesale/wholesale-businesses.css` | 32 | wholesale business register fields, paper actions, void row and collection preview |
| `apps/web/src/features/wholesale/wholesale-sale.css` | 79 | wholesale counter: steps, search, picks, table, totals, collection |
| `apps/web/src/inventory.css` | 963 | inventory view, location tabs, stock filters, product cards/list and narrow inventory layout |
| `apps/web/src/shared/administration.css` | 57 | account administration panels and table |
| `apps/web/src/shared/catalog-prices.css` | 325 | catalogue panels, kind tabs, filters, dense table, drawer bodies, chips |
| `apps/web/src/shared/point-of-sale.css` | 543 | sale workspace `1fr + 380px`, sticky cart, line controls, payments, sales history |
| `apps/web/src/shared/ui/overlay.css` | 69 | shared overlay primitives: backdrop, lateral drawer, centred confirmation modal, entry motion and reduced-motion guard |
| `apps/web/src/style.css` | 1336 | `:root` tokens, base controls and shell (sidebar, top bar, main padding), tables, pager, purchase-kind steps, mobile shell, metrics workspace, cash workspace and ledger, adjustment kinds, cash motives administration |
| `apps/web/src/transfer-list.css` | 709 | pending transfers list: heading, action summary, status filters, results |

No Tailwind `@theme` block, no `tailwind.config.*`, no token file and no component-library folder exist: `style.css` only does `@import "tailwindcss"` and then writes plain CSS. The eight custom properties listed below are the whole declared token layer.

## Design system sync — 2026-12-19
Measured by extracting every `#hex`, `rgb()`, `font-size`, `font-weight`, `font-family`, `border-radius`, `box-shadow`, `letter-spacing`, declared `--property`, `@media`, transition/animation and `padding`/`gap`/`margin` length from the 32 files, then comparing the sets against the 2026-12-04 tables.

| Group | 2026-12-04 | 2026-12-19 | Delta |
| --- | --- | --- | --- |
| Sources | 20 rows (17 base + 3) named in `system.md`; `system.html` counted 3 818 lines | 32 files, 14468 lines | +12 files, +10 650 lines; moved paths corrected |
| Colors | 69 representations | 64 representations (62 hex/keyword + 2 `rgb()`) | −5 net: removed `#272327`, `#9B2424`, `#D9BCC6`, `#F5EDEF`, `#F9F6F7`, `#FDFBFC`; added `#2421240A` |
| Type sizes | 16 + `inherit` | 19 + `inherit` | +3: `10.5px`, `14.5px`, `19px` |
| Weights | 4 | 4 | unchanged |
| Font families | 2 | 2 | unchanged: `Inter, sans-serif` + monospace stack |
| Radii | 10 simple values | 10 simple values + 7 directional/corner forms | simple set unchanged; corner forms now documented |
| Spacing scale steps / distinct positive lengths | 21 scale steps (29 distinct positive lengths claimed) | 21 scale steps (37 distinct positive lengths) | scale unchanged; one-off count corrected |
| Shadows | 11 values + `none` (12 entries) | 17 values + `none` (18 entries) | +6 shadow values |
| Letter spacing | 9 | 13 | +4: `-.025em`, `.02em`, `.05em`, `inherit`/`normal` accounted |
| Custom properties | 8 declared | 8 declared | unchanged |
| Breakpoints | 10 | 14 `max-width` + 3 `min-width` + hover/reduced-motion queries | +7 width breakpoints |
| Motion | not documented | separate `## Motion` section | transitions, keyframes and reduced-motion guards recorded |
| Undeclared `var(--ink)` | reported in 1 file | referenced in 3 files (`features/closing/closings.css`, `features/warranty/warehouse-warranty.css`, `features/wholesale/wholesale-businesses.css`) | defect widened, still undeclared |

New or moved source groups since the last sync: `features/closing/closings.css` grew from 302 to 1 243 lines (branch decision, balances, corrections, catalogue drawer, expenses, narrow layout); `shared/catalog-prices.css` (325), `shared/point-of-sale.css` (543), `features/warranty/*.css`, `features/stock/*.css`; and the previously unlisted `inventory.css`, `transfer-list.css`, `features/ledger/ledger.css`, `features/proformas/proformas.css`, `features/wholesale/*.css`, `features/transfer/transfer-acta.css`, `transfer-creation-modal.css`, `transfer-decision.css`, `transfer-review.css`, `warehouse-transfer-audit.css`, `TransferUnifiedReconciliation.css`, `transfer-cancellation.css`. No token value was added to the base layer.

## Colors
**64 distinct representations**: 62 hex/keyword values (including the `#0000` transparent keyword) plus 2 `rgb()` forms. Eight are declared as custom properties; the rest are literals documented with an alias. `#fff` and the `white` keyword are recorded as `#FFFFFF`; hex case is normalised to upper case; alpha suffixes are kept exactly as written.

### Custom properties declared in the source
Six live in the `:root` block of `apps/web/src/style.css` and are the visual token layer. Two more are local to the settlement workspace in `apps/web/src/features/closing/closings.css`. Those eight are every custom property the stylesheets declare.

| Token | Value | Source | Used for |
|---|---|---|---|
| `--wine` | `#7A1F3D` | `apps/web/src/style.css` | primary action, active navigation, focus ring, selected state |
| `--hover` | `#5B162D` | `apps/web/src/style.css` | primary hover only |
| `--tint` | `#F5E8ED` | `apps/web/src/style.css` | contextual and selected backgrounds, chips, notices |
| `--page` | `#F8F6F4` | `apps/web/src/style.css` | canvas, table head, quiet surfaces |
| `--border` | `#DED7DA` | `apps/web/src/style.css` | decorative dividers, panel edges |
| `--muted` | `#6B6267` | `apps/web/src/style.css` | secondary text, labels, quiet marks |
| `--closing-sticky-top` | `72px` | `apps/web/src/features/closing/closings.css` | the settlement rail's stick point under the 56px bar |
| `--closing-bar-room` | `96px`, redeclared `140px` in the mobile query | `apps/web/src/features/closing/closings.css` | the room the sticky action bar reserves so it never covers a row |

### Custom property referenced but never declared
`--ink` is referenced in `apps/web/src/features/closing/closings.css`, `apps/web/src/features/warranty/warehouse-warranty.css`, `apps/web/src/features/wholesale/wholesale-businesses.css` and no stylesheet declares it. It is the one dangling reference in the tree: rules using it silently inherit instead of painting `#242124`. Recorded as a project defect, not as a token; an artboard must write the literal `#242124`, never `var(--ink)`. See *Defects found*.

### Literal values (documentation aliases, not custom properties)
The table below holds every color representation the sources write out literally, including the six base values above (they are repeated as literals across the section stylesheets) and the `#0000` transparent keyword. The alias is documentation only; the value is the token. Ordered by occurrence count.

| Alias | Literal value | Occurrences | First source | Usage (first selector / role) | Also in |
|---|---|---:|---|---|---|
| `surface` | `#FFFFFF` | 561 | `apps/web/src/features/admin/password.css` | `.catalog-panel` | `features/closing/closings.css` (61), `features/closing/metrics-consolidated.css` (9), `features/ledger/ledger.css` (11), `features/proformas/proformas.css` (11) |
| `ink` | `#242124` | 246 | `apps/web/src/features/closing/closings.css` | `:root` | `features/ledger/ledger.css` (3), `features/proformas/proformas.css` (8), `features/stock/stock-adjustments.css` (5), `features/stock/stock-entry.css` (17) |
| `reject-ink` | `#991515` | 91 | `apps/web/src/features/closing/closings.css` | `.transfer-decision .transfer-reject` | `features/closing/metrics-consolidated.css` (2), `features/ledger/ledger.css` (3), `features/proformas/proformas.css` (6), `features/stock/stock-adjustments.css` (2) |
| `transparent` | `#0000` | 64 | `apps/web/src/features/closing/closings.css` | `.catalog-kinds button` | `features/stock/stock-adjustments.css` (3), `features/stock/stock-entry.css` (3), `features/transfer/transfer-acta.css` (1), `features/transfer/transfer-approved.css` (1) |
| `soft-shadow` | `#2421240D` | 55 | `apps/web/src/features/admin/password.css` | `.login-card` | `features/closing/closings.css` (4), `features/ledger/ledger.css` (1), `features/proformas/proformas.css` (2), `features/stock/stock-entry.css` (2) |
| `received-ink` | `#047857` | 37 | `apps/web/src/features/closing/closings.css` | `.pending-list .pending-status.status-received` | `features/closing/metrics-consolidated.css` (1), `features/ledger/ledger.css` (1), `features/proformas/proformas.css` (4), `features/stock/stock-adjustments.css` (2) |
| `shortage-bg` | `#FFF0F0` | 33 | `apps/web/src/features/closing/closings.css` | `.receipt-discrepancy.shortage` | `features/closing/metrics-consolidated.css` (1), `features/ledger/ledger.css` (1), `features/proformas/proformas.css` (4), `features/stock/stock-adjustments.css` (1) |
| `muted` | `#6B6267` | 30 | `apps/web/src/features/transfer/transfer-approved.css` | `:root` | `features/transfer/transfer-detail.css` (9), `features/transfer/transfer-received.css` (8), `features/transfer/transfer-transit.css` (6), `style.css` (1) |
| `warning-ink` | `#805400` | 26 | `apps/web/src/features/closing/closings.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | `features/closing/metrics-consolidated.css` (1), `features/proformas/proformas.css` (2), `features/stock/stock-entry.css` (3), `features/warranty/warranty-cases.css` (1) |
| `warning-bg` | `#FFFBEF` | 25 | `apps/web/src/features/closing/closings.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | `features/closing/metrics-consolidated.css` (1), `features/stock/stock-entry.css` (1), `features/transfer/transfer-receipt.css` (2), `features/warranty/warranty-cases.css` (1) |
| `shortage-border` | `#FFDAD6` | 24 | `apps/web/src/features/closing/closings.css` | `.receipt-discrepancy.shortage` | `features/closing/metrics-consolidated.css` (1), `features/ledger/ledger.css` (1), `features/proformas/proformas.css` (1), `features/stock/stock-adjustments.css` (1) |
| `border` | `#DED7DA` | 22 | `apps/web/src/features/transfer/transfer-approved.css` | `:root` | `features/transfer/transfer-detail.css` (7), `features/transfer/transfer-received.css` (6), `features/transfer/transfer-transit.css` (4), `style.css` (1) |
| `warning-border` | `#E8CF86` | 21 | `apps/web/src/features/closing/closings.css` | `.receipt-discrepancy.excess, .receipt-discrepancy.unexpected` | `features/closing/metrics-consolidated.css` (1), `features/stock/stock-entry.css` (1), `features/warranty/warranty-cases.css` (1), `style.css` (7) |
| `received-bg` | `#ECFDF5` | 21 | `apps/web/src/features/closing/closings.css` | `.pending-list .pending-status.status-received` | `features/closing/metrics-consolidated.css` (1), `features/proformas/proformas.css` (2), `features/stock/stock-adjustments.css` (1), `features/stock/stock-entry.css` (1) |
| `reject-border` | `#CCAAAA` | 20 | `apps/web/src/features/closing/closings.css` | `.transfer-decision .transfer-reject` | `features/closing/metrics-consolidated.css` (1), `features/ledger/ledger.css` (1), `features/proformas/proformas.css` (3), `features/stock/stock-entry.css` (5) |
| `received-border` | `#A7F3D0` | 19 | `apps/web/src/features/closing/closings.css` | `.pending-list .pending-status.status-received` | `features/closing/metrics-consolidated.css` (1), `features/proformas/proformas.css` (2), `features/stock/stock-adjustments.css` (1), `features/stock/stock-entry.css` (1) |
| `wine` | `#7A1F3D` | 15 | `apps/web/src/features/transfer/transfer-actions.css` | `:root` | `features/transfer/transfer-approved.css` (1), `features/transfer/transfer-detail.css` (4), `features/transfer/transfer-received.css` (4), `style.css` (1) |
| `disabled-ink` | `#595459` | 11 | `apps/web/src/features/closing/closings.css` | `.count-corrections button:disabled` | `features/stock/stock-entry.css` (2), `features/transfer/transfer-detail.css` (1), `features/transfer/warehouse-transfer-audit.css` (2), `shared/point-of-sale.css` (2) |
| `modal-shadow` | `#24212433` | 10 | `apps/web/src/features/stock/stock-adjustments.css` | `.transfer-review` | `features/transfer/TransferUnifiedReconciliation.css` (1), `features/transfer/transfer-cancellation.css` (1), `features/transfer/transfer-creation-modal.css` (1), `features/transfer/transfer-decision.css` (1) |
| `disabled-bg` | `#EFEDEF` | 10 | `apps/web/src/features/closing/closings.css` | `.count-corrections button:disabled` | `features/stock/stock-entry.css` (2), `features/transfer/transfer-detail.css` (1), `features/transfer/warehouse-transfer-audit.css` (2), `shared/point-of-sale.css` (1) |
| `disabled-border` | `#AAA5AA` | 9 | `apps/web/src/features/closing/closings.css` | `.count-corrections button:disabled` | `features/stock/stock-entry.css` (2), `features/transfer/transfer-detail.css` (1), `features/transfer/warehouse-transfer-audit.css` (2), `shared/point-of-sale.css` (1) |
| `action-alert` | `#BA1A1A` | 7 | `apps/web/src/style.css` | `.transfer-action-badge` | — |
| `page` | `#F8F6F4` | 7 | `apps/web/src/features/transfer/transfer-detail.css` | `:root` | `style.css` (2) |
| `decision-backdrop` | `rgb(36 33 36 / 45%)` | 7 | `apps/web/src/features/stock/stock-adjustments.css` | `.transfer-decision-backdrop` | `features/warranty/warranty-cases.css` (1), `shared/ui/overlay.css` (1), `style.css` (3) |
| `creation-backdrop` | `#24212466` | 5 | `apps/web/src/features/transfer/TransferUnifiedReconciliation.css` | `.transfer-creation .creation-dialog-backdrop` | `features/transfer/transfer-creation-modal.css` (1), `features/transfer/transfer-receipt.css` (1), `features/transfer/transfer-review.css` (1), `style.css` (1) |
| `approved-border` | `#D9B3C1` | 5 | `apps/web/src/features/closing/closings.css` | `.transfer-outcome-metrics.approved dl:last-child` | `style.css` (2) |
| `decision-shadow` | `rgb(0 0 0 / 20%)` | 4 | `apps/web/src/features/warranty/warranty-cases.css` | `.transfer-decision-modal` | `shared/ui/overlay.css` (1), `style.css` (2) |
| `approved-ink` | `#22633B` | 3 | `apps/web/src/features/transfer/transfer-received.css` | `.pending-status.status-approved` | `features/transfer/warehouse-transfer-audit.css` (1), `style.css` (1) |
| `creation-foot-shadow` | `#2421240A` | 3 | `apps/web/src/features/transfer/transfer-creation-modal.css` | sombra de pie pegado en modales de creación, recibo y revisión | `features/transfer/transfer-receipt.css` (1), `features/transfer/transfer-review.css` (1) |
| `receipt-difference-ink` | `#935600` | 3 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-difference.different` | — |
| `approved-bg` | `#EDF7F0` | 3 | `apps/web/src/features/transfer/transfer-received.css` | `.pending-status.status-approved` | `features/transfer/warehouse-transfer-audit.css` (1), `style.css` (1) |
| `tint` | `#F5E8ED` | 3 | `apps/web/src/features/transfer/transfer-approved.css` | `:root` | `style.css` (2) |
| `table-head-soft` | `#FCFAFB` | 3 | `apps/web/src/features/transfer/transfer-approved.css` | `.transfer-approved-products .transfer-detail-items th` | `features/transfer/transfer-received.css` (1), `features/transfer/transfer-transit.css` (1) |
| `receipt-matched-ink` | `#08745A` | 2 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-difference.matched` | — |
| `transit-ink` | `#624A53` | 2 | `apps/web/src/features/transfer/transfer-transit.css` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | `features/transfer/warehouse-transfer-audit.css` (1) |
| `received-difference-ink` | `#925400` | 2 | `apps/web/src/features/transfer/transfer-received.css` | `.received-difference` | — |
| `receipt-matched-border` | `#A7EFD4` | 2 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-difference.matched` | — |
| `transit-border` | `#DDBCC7` | 2 | `apps/web/src/features/transfer/transfer-transit.css` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | `features/transfer/warehouse-transfer-audit.css` (1) |
| `receipt-difference-border` | `#EFD18B` | 2 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-difference.different` | — |
| `receipt-matched-bg` | `#EFFCF6` | 2 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-difference.matched` | — |
| `transit-bg` | `#F4ECEF` | 2 | `apps/web/src/features/transfer/transfer-transit.css` | `.transfer-transit-detail .transfer-transit-heading .pending-status.status-in_transit` | `features/transfer/warehouse-transfer-audit.css` (1) |
| `restitution-ink` | `#065F46` | 1 | `apps/web/src/style.css` | `.transfer-restitutions .restitution-closed` | — |
| `received-matched-ink` | `#22763B` | 1 | `apps/web/src/features/transfer/transfer-received.css` | `.received-matched` | — |
| `history-positive` | `#23815A` | 1 | `apps/web/src/style.css` | `.transfer-history li::before` | — |
| `review-backdrop` | `#24212473` | 1 | `apps/web/src/style.css` | `.review-backdrop` | — |
| `hover` | `#5B162D` | 1 | `apps/web/src/style.css` | `:root` | — |
| `action-categories-ink` | `#6D5733` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-action-categories li` | — |
| `action-summary-icon-ink` | `#91621E` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-action-summary-icon` | — |
| `restitution-border` | `#A7D9C3` | 1 | `apps/web/src/style.css` | `.transfer-restitutions .restitution-closed` | — |
| `received-detail-border` | `#BDE2C4` | 1 | `apps/web/src/features/transfer/transfer-received.css` | `.transfer-received-detail .pending-status.status-received` | — |
| `action-summary-accent` | `#C38E32` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-pending > .transfer-action-summary` | — |
| `approved-pill-border` | `#E7C6D2` | 1 | `apps/web/src/features/transfer/transfer-approved.css` | `.transfer-approved-detail .transfer-approved-heading .pending-status.status-approved` | — |
| `action-summary-border` | `#E7D6B7` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-pending > .transfer-action-summary` | — |
| `action-categories-border` | `#E9DDC9` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-action-categories li` | — |
| `skeleton-bg` | `#F2EEF0` | 1 | `apps/web/src/features/transfer/transfer-received.css` | `.received-skeleton > span` | — |
| `notice-overlay` | `#F5E8ED99` | 1 | `apps/web/src/style.css` | `.login-notice` | — |
| `closing-outside-bg` | `#F5F1F3` | 1 | `apps/web/src/features/closing/closings.css` | `.closing-table tr.outside td` | — |
| `action-summary-icon-bg` | `#F7EBD4` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-action-summary-icon` | — |
| `variant-overlay` | `#F8F6F466` | 1 | `apps/web/src/style.css` | `.variant` | — |
| `table-foot-bg` | `#FAF7F8` | 1 | `apps/web/src/features/transfer/transfer-received.css` | `.received-table tfoot` | — |
| `action-summary-bg` | `#FFF9EF` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-pending > .transfer-action-summary` | — |
| `received-discrepant-bg` | `#FFFDF5` | 1 | `apps/web/src/features/transfer/transfer-received.css` | `.received-table .received-discrepant` | — |
| `receipt-discrepant-bg` | `#FFFDF7` | 1 | `apps/web/src/features/transfer/transfer-receipt.css` | `.receipt-preview-table .receipt-preview-discrepant` | — |
| `action-categories-bg` | `#FFFDFA` | 1 | `apps/web/src/features/transfer/transfer-actions.css` | `.transfer-action-categories li` | — |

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
**Two families**. The body family is declared once: `Inter, sans-serif` (`apps/web/src/style.css:4`). The app ships Inter as local files of `@fontsource/inter` 5.3.0 (`apps/web/src/main.tsx` imports the 400, 500, 600 and 700 weights), so the product never asks a CDN for a glyph. The second is a **monospace stack**, `ui-monospace, SFMono-Regular, Menlo, monospace`, declared in nine stylesheets (`ledger.css`, `proformas.css`, `stock-entry.css`, `warehouse-transfer-audit.css`, `warranty-cases.css`, `wholesale-businesses.css`, `wholesale-sale.css`, `point-of-sale.css`, plus inherited code rules): it marks a document code a person reads or dictates, never set in Inter because `0` and `O` must not be confusable. Textarea and `kbd` rules only ever say `font-family: inherit`.

An artboard is one self-contained file that may not reference those files, so it falls back to the declared generic `sans-serif` and `monospace`: it renders a different face and its measured text widths are approximate, which is why no artboard claims to reproduce the product's exact metrics.

Base size `14px` on `:root`. **19 numeric sizes plus `inherit`** appear:

| Size | Occurrences | Source example | Role in the product |
|---|---:|---|---|
| `10px` | 21 | `apps/web/src/features/closing/closings.css` | mobile badge, table cell label |
| `10.5px` | 7 | `apps/web/src/features/transfer/transfer-creation-modal.css` | body |
| `11px` | 247 | `apps/web/src/features/closing/closings.css` | captions, table heads, tags, meta, evidence link |
| `11.5px` | 37 | `apps/web/src/features/closing/closings.css` | kind chip, compact copy |
| `12px` | 351 | `apps/web/src/features/admin/password.css` | labels, secondary body, nav, cash meta |
| `12.5px` | 99 | `apps/web/src/features/closing/closings.css` | kind explanation line, document code, warranty reason, correction copy |
| `13px` | 228 | `apps/web/src/features/closing/closings.css` | body, inputs, table cells, cash table |
| `13.5px` | 15 | `apps/web/src/features/transfer/TransferUnifiedReconciliation.css` | kind choice title, reconciliation review action |
| `14px` | 46 | `apps/web/src/features/closing/closings.css` | root size, compact headings |
| `14.5px` | 1 | `apps/web/src/inventory.css` | mobile product card title |
| `15px` | 26 | `apps/web/src/features/closing/closings.css` | dialog sub-headings |
| `16px` | 31 | `apps/web/src/features/closing/closings.css` | panel headings, receipt values, balances |
| `17px` | 13 | `apps/web/src/features/proformas/proformas.css` | pending heading, price |
| `18px` | 37 | `apps/web/src/features/closing/closings.css` | brand, top bar, panel h2 |
| `19px` | 1 | `apps/web/src/features/transfer/transfer-dispatch.css` | dispatch confirmation header |
| `20px` | 28 | `apps/web/src/features/closing/closings.css` | mobile h1, totals |
| `22px` | 28 | `apps/web/src/features/admin/password.css` | page h1, dialog h2, cash band |
| `24px` | 14 | `apps/web/src/features/stock/stock-entry.css` | login h1, detail total |
| `26px` | 3 | `apps/web/src/features/warranty/warehouse-warranty.css` | measuring figure, lead band value |
| `inherit` | 1 | `apps/web/src/shared/point-of-sale.css` | receipt cell note |

Weights: `400` (35), `500` (27), `600` (480), `700` (93), plus `inherit` (1). Line heights: fixed `14px`, `16px`, `18px`, `19px`, `20px`, `22px`, `24px`, `32px`, plus ratios `1`, `1.3`, `1.35`, `1.4`, `1.5`, `1.55`, `1.6`. Dense rows use the fixed 16/18 px values; prose uses 1.5–1.6.

Letter spacing: **13 values** — `.04em` (104), `0` (25), `-.01em` (19), `.03em` (19), `-.02em` (14), `.06em` (12), `-.015em` (11), `normal` (8), `.08em` (5), `.05em` (2), `-.025em` (1), `.02em` (1), `inherit` (1). Numerals: `font-variant-numeric: tabular-nums` on every quantity, unit total, price, date, balance and metrics figure (`td:nth-child(n+5)`, `.stock-totals dd`, `.metrics-amount`, `.closing-*`, `.cash-band-value`, `.closing-balances strong`).

## Spacing
**37 distinct positive lengths** appear in `padding`, `gap` and `margin`; 21 of them form the reusable scale below; the rest are one-off optical offsets listed after it. This is a selected scale, not every positional value in source.

| Value | Occurrences | Source example | Role |
|---|---:|---|---|
| `1px` | 13 | `apps/web/src/features/closing/closings.css` | hairline seam (`metrics-band`, `gap:1px`); row/detail separators |
| `2px` | 107 | `apps/web/src/features/closing/closings.css` | badge padding, action offsets |
| `3px` | 31 | `apps/web/src/features/closing/closings.css` | chip padding, icon marks, radius of tags |
| `4px` | 215 | `apps/web/src/features/closing/closings.css` | sidebar nav gap, brand padding, control icon gap |
| `5px` | 11 | `apps/web/src/features/closing/metrics-consolidated.css` | compact control padding |
| `6px` | 230 | `apps/web/src/features/closing/closings.css` | toggle/checkbox padding, control spacing |
| `7px` | 13 | `apps/web/src/features/closing/closings.css` | compact select padding |
| `8px` | 514 | `apps/web/src/features/admin/password.css` | button gap and vertical padding, field padding |
| `9px` | 13 | `apps/web/src/features/closing/closings.css` | kind button padding |
| `10px` | 383 | `apps/web/src/features/admin/password.css` | brand gap, input padding, table row padding |
| `12px` | 702 | `apps/web/src/features/admin/password.css` | button horizontal padding, sidebar padding, panel gap |
| `14px` | 170 | `apps/web/src/features/closing/closings.css` | login notice padding, kind-choice padding |
| `16px` | 432 | `apps/web/src/features/admin/password.css` | main gap, panel padding |
| `18px` | 24 | `apps/web/src/features/closing/closings.css` | band cell padding |
| `20px` | 101 | `apps/web/src/features/closing/closings.css` | pending summary padding, login footer padding |
| `22px` | 6 | `apps/web/src/features/closing/metrics-consolidated.css` | action summary padding |
| `24px` | 82 | `apps/web/src/features/admin/password.css` | inventory heading padding, stock panel padding |
| `28px` | 3 | `apps/web/src/features/transfer/transfer-acta.css` | login submit margin-top |
| `32px` | 5 | `apps/web/src/style.css` | login header padding |
| `40px` | 3 | `apps/web/src/style.css` | login card padding, main left padding |
| `48px` | 1 | `apps/web/src/style.css` | login main padding |

One-off positive offsets outside the 21-step scale: `11px`, `26px`, `34px`, `36px`, `38px`, `42px`, `44px`, `50px`, `54px`, `80px`, `94px`, `96px`, `112px`, `140px`, `200px`, `240px`; the negative overlaps `-1px`, `-8px` and `-16px`. Compound paddings are combinations of the scale: `5px 12px`, `7px 11px`, `8px 12px`, `10px 12px`, `10px 14px`, `12px 16px`, `14px 16px`, `16px 18px`, `20px 22px`, `20px 24px`, `24px 32px`, `16px 18px 14px`.

## Radius
All 10 simple radius values from the previous sync remain, plus seven directional corner forms introduced by sheets that need a panel attached to a footer:

| Value | Occurrences | Source example | Role |
|---|---:|---|---|
| `4px` | 181 | `apps/web/src/features/admin/password.css` | buttons, inputs, `.results`, stock panels |
| `6px` | 122 | `apps/web/src/features/stock/stock-entry.css` | dialog bodies, warning notes, filter groups |
| `8px` | 112 | `apps/web/src/features/admin/password.css` | login logo, mobile cards, closing balances, cash panels |
| `0` | 41 | `apps/web/src/features/closing/closings.css` | navigation strips meet square; also reset on buttons/tabs |
| `999px` | 32 | `apps/web/src/features/closing/closings.css` | action badges, stock chips, status pills, read-only pills |
| `3px` | 24 | `apps/web/src/features/closing/closings.css` | `.polarity`, `.badge`, `.tag`, small code chips |
| `50%` | 7 | `apps/web/src/features/transfer/transfer-actions.css` | history dots, circular markers |
| `20px` | 3 | `apps/web/src/features/transfer/transfer-approved.css` | approved-status pills |
| `12px` | 2 | `apps/web/src/style.css` | login card, transfer review modal, unified modal |
| `2px` | 1 | `apps/web/src/features/transfer/transfer-received.css` | focus-visible detail |

Directional corner forms (all present in source): `0 4px 4px 0` (`closings.css`), `4px 4px 0 0` (`closings.css`, `transfer-creation-modal.css`), `0 0 4px 4px` (`closings.css`), `0 0 8px 8px` (`transfer-dispatch.css`), `8px 8px 0 0` (`transfer-creation-modal.css`), `0 6px 6px 0` (`warranty-cases.css`), `4px 0 0 4px` (`point-of-sale.css`).

## Shadows
**17 values plus the `none` reset.** The 2026-12-19 sync adds six values used by the newer transfer/receipt/review screens. Inseparable from motion: no shadow animates with scroll.

| Value | Occurrences | Source | Role |
|---|---:|---|---|
| `0 1px 2px #2421240D` | 51 | `apps/web/src/features/admin/password.css` | rest shadow of panels and cards (46 in `admin/password.css` and others, 5 in `closings.css`) |
| `none` | 14 | `apps/web/src/features/closing/closings.css` | — |
| `inset 0 0 0 1px var(--wine)` | 10 | `apps/web/src/features/closing/closings.css` | pressed supplier/kind choice, active balance |
| `0 12px 32px #24212433` | 6 | `apps/web/src/features/transfer/TransferUnifiedReconciliation.css` | unified reconciliation modal |
| `inset 3px 0 0 var(--wine)` | 6 | `apps/web/src/features/closing/closings.css` | row that needs the reader: selected bandeja row, outside row, changed count row, diff row |
| `inset 0 0 0 2px var(--wine)` | 5 | `apps/web/src/features/closing/closings.css` | pressed desk figure and pressed band cell |
| `0 16px 48px rgb(0 0 0 / 20%)` | 4 | `apps/web/src/features/warranty/warranty-cases.css` | decision dialog and confirmation modal |
| `0 -6px 12px #2421240a` | 3 | `apps/web/src/features/transfer/transfer-creation-modal.css` | sticky footers of creation, receipt and review modals |
| `0 -2px 10px #2421240D` | 2 | `apps/web/src/features/closing/closings.css` | sticky action bar |
| `0 20px 50px #24212433` | 2 | `apps/web/src/shared/ui/overlay.css` | lateral drawer and wide correction panel |
| `inset 2px 0 0 var(--wine)` | 2 | `apps/web/src/shared/catalog-prices.css` | expanded catalogue row |
| `inset 3px 0 0 #E8CF86` | 2 | `apps/web/src/features/closing/closings.css` | changed count row (amber) |
| `inset 3px 0 0 var(--wine), 0 1px 2px #2421240D` | 2 | `apps/web/src/features/closing/closings.css` | mobile diff row card |
| `-4px 0 24px #24212433` | 1 | `apps/web/src/features/stock/stock-adjustments.css` | stock adjustment drawer |
| `0 0 0 3px var(--tint)` | 1 | `apps/web/src/features/warranty/warranty-cases.css` | timeline release marker halo |
| `0 16px 48px #24212433` | 1 | `apps/web/src/features/transfer/transfer-dispatch.css` | dispatch modal |
| `inset -1px -1px 0 var(--border)` | 1 | `apps/web/src/features/stock/stock-entry.css` | inner cell seam relief |
| `inset 0 0 0 3px white` | 1 | `apps/web/src/style.css` | pressed kind dot inner ring |

## Motion
The product is deliberately quiet: there is no scroll-linked animation, no staggered entrance system and no looping decorative motion. Interaction feedback is short CSS transitions, the shared overlay entry, and one loading skeleton pulse.

### Transitions

Declarations in source: 194 position/colour/transform transitions with durations `.10s` (40), `.12s` (1), `.14s` (12) and `.15s` (141), all `ease`; plus 20 `none` resets and 3 `none !important` reduced-motion resets. The common property sets are `background-color .15s ease, border-color .15s ease, transform .10s ease` and `background-color .15s ease, color .15s ease, border-color .15s ease, transform .15s ease`. Hover moves are 1px press steps (`transform: translateY(1px); button:active`) and card rows lift by colour only; nothing tilts. There is no declared stagger.

### Keyframes and animations

| Name | Declaration | Source | Role |
|---|---|---|---|
| `ui-drawer-in` | `.18s ease-out`; `translateX(24px)` + opacity 0 → 0 + opacity 1 | `apps/web/src/shared/ui/overlay.css` | drawer entry |
| `ui-modal-in` | `.15s ease-out`; `scale(.98)` + opacity 0 → 1 + opacity 1 | `apps/web/src/shared/ui/overlay.css` | modal entry |
| `received-skeleton-pulse` | `1.4s ease-in-out infinite` | `apps/web/src/features/transfer/transfer-received.css` | loading skeleton pulse |

Easing curves in use: `ease`, `ease-out`, `ease-in-out`. No `cubic-bezier` token is declared.

### Reduced motion

25 `@media (prefers-reduced-motion: reduce)` guards (23 declarations) turn transitions and animations off (`transition: none`, `animation: none`); 2 `prefers-reduced-motion: no-preference` guards restrict entry motion to users who opt in (`overlay.css`, `transfer-received.css`); one `@media (hover: hover)` guard limits hover motion. Every artboard must keep motion under `prefers-reduced-motion: reduce` disabled, never hide content behind motion, and never animate on scroll.

## Layout and breakpoints
| Constant | Value | Source |
|---|---|---|
| Sidebar width | `240px`, fixed, white | `.sidebar` (`apps/web/src/style.css`) |
| Top bar height | `56px`, fixed, white | `.app-header` (`apps/web/src/style.css`) |
| Main desktop padding | `80px 24px 24px 40px` | `.inventory-main` (`apps/web/src/style.css`) |
| Content max width | `1600px` (stock, catalogue, closings), `1400px` (transfer creation) | `.stock-entry`, `.catalog-prices`, `.transfer-creation` |
| Workspace split | `minmax(0,1fr) 380px` (POS cart, closing rail), `360px` (closing decision), cash columns `minmax(0,1fr) 372px`, proformas rail | `point-of-sale.css`, `closings.css`, `style.css`, `proformas.css` |
| Panel padding | `24px` desktop, `16px` at `767px`; cash panel `16px 18px` | `stock-entry.css`, `style.css` |
| Control target | `44px` minimum on interactive controls | `button`, `.closing-bar-action button`, `.cash-submit` |
| Dense row height | `40px` head, `44px` body | `th`, `td`, `.closing-table`, `.cash-table` |
| Dense tray region | `max-height: 60vh`, sticky head, `44px` rows | `.closing-table-wrap`, `.closing-bandeja-table-wrap` |
| Mobile shell | `390px` max width, bottom nav `64px`, `112px` / `140px` clearance | `.warehouse`, `.bottom-nav` (`style.css`), `closings.css` |
| Breakpoints | `max-width: 1279, 1200, 1199, 1150, 1100, 1080, 1050, 1023, 900, 820, 767, 600, 560, 520`; `min-width: 1050, 900, 601`; `hover: hover`; reduced-motion queries | media queries across the 32 files |
`767px` is the desktop→mobile shell switch; `1023px` folds the consolidated branch band from four figures to two; `min-width:1050px` is a transfer panel going two-column; `1100px` stacks cash columns and metrics bottom; `1200px` folds closing band to two; `1279px` stacks the settlement decision rail. Motion guards: two `prefers-reduced-motion: no-preference` opt-ins and `prefers-reduced-motion: reduce` resets in 25 places.

## Component rules
- **Shell.** Fixed 240px white sidebar with the wine brand, 12px nav gap steps of 4px, the active destination as `tint` background with a 2px wine left marker, and an identity block on `page` at the bottom. 56px top bar with the screen name at 18px and the assigned location at 12px, `muted` label with `ink` value. Source: `.sidebar`, `.side-nav`, `.identity`, `.app-header` (`apps/web/src/style.css`).
- **Page heading.** Uppercase `muted` 11px breadcrumb with `.04em`, `h1` 22px/600/`-.015em`, one 13px `muted` sentence under it. Source: `.stock-entry-heading` (`features/stock/stock-entry.css`), `h1` (`style.css`).
- **Panel.** White, 1px `border`, 4px radius (8px in the closing/cash/pos screens), `0 1px 2px #2421240D`, 24px padding, 16px gap; heading 18px/600 with a 12px `muted` line and a quiet `tag` on the right. Source: `.stock-entry-panel`, `.stock-panel-head`, `.cash-panel` (`style.css`), `.closing-panel` (`closings.css`).
- **Primary action.** Wine fill, white 600 label, wine border, 4px radius; hover to `--hover`; the only filled control on a screen. A disabled primary keeps `opacity:.72` or swaps to the full disabled set. Source: `.primary` (`style.css`).
- **Secondary action.** White fill, 1px boundary (`--muted` when it is a control boundary; `--border` only for quiet in-panel actions), ink label; hover to `tint`. Source: `button` (`style.css`).
- **Disabled action.** The full set `disabled-bg #EFEDEF`, `disabled-ink #595459`, `disabled-border #AAA5AA`; the reason is written beside the control because a disabled control cannot take focus. Source: `style.css`, `closings.css` (`.closing-reject:disabled`), `overlay.css`.
- **Focus.** `outline: 2px solid var(--wine); outline-offset: 3px` on every focusable element; on wine-filled controls the outline flips to white and sits inside the edge (`outline-offset: -4px`). The closing/cash screens tighten to `-3px` inside tabs/panels. Source: `style.css`, `closings.css`, `overlay.css`.
- **Field.** White, 1px `--muted` boundary, 4px radius, `10px 12px` padding; 44px minimum in operational forms; uppercase 11px/`.04em` label above. Textareas min 64px (motive boxes 84px). Source: `input`, `.search-field`, `.cash-form`, `.closing-motive` (`closings.css`).
- **Tag vs chip.** `tag` = 4px 8px, 3px radius, `page` fill, 1px `border`, `muted` 11px, for neutral state (`Sin elegir`, `33 productos`). `chip` = 3px 10px, 999px radius, `tint` fill, `wine` 11.5px/600, for the document's own context. Status pills = 999px radius, 11px/600, four pairs: quiet (`page`/`muted`/`border`), wine (`tint`/`wine`), ok (`#ECFDF5`/`#047857`/`#A7F3D0`), warn (`#FFFBEF`/`#805400`/`#E8CF86`); the label is always written. Source: `.stock-tag`, `.stock-chip`, `.warranty-pill`, `.closing-tag`, `.closing-state`.
- **Table.** Full width, `13px`, collapsed borders; 40px uppercase `muted` 11px head on `page`; 44px rows; 1px `border` bottom; numeric columns right-aligned with tabular numerals; `white-space: nowrap` on dense tray rows and only normal wrapping on long ledger motives. `.closing-table-wrap` bounds height to `60vh` with sticky `th` and thin scrollbar; `.closing-bandeja-table` and `.closing-bandeja-table-wrap` reuse the same head/row rules. Source: `table`, `th`, `td` (`style.css`), `.closing-table` (`closings.css`), `.closing-bandeja*` (`closings.css`).
- **Bandeja controls.** Status filter group `.closing-seg`: 44px `aria-pressed` buttons with 11px bold count in ink/wine; selected = `tint`, wine border and `inset 0 0 0 1px var(--wine)`. Search `.closing-bandeja-search`: labelled 44px input, `flex: 1 1 240px; max-width: 320px`. Pager `.pager`: `page` strip with `range` text, 12px page-size select, `Anterior`/`Siguiente página` buttons, `.current-page` wine tile; at 767px controls keep 44px and wrap. Source: `style.css`, `closings.css`, `Pager.tsx`.
- **Polarity mark.** 3px 7px, `page` fill, 1px `border`, 3px radius, 11px — a badge, not a control. Source: `.polarity` (`style.css`).
- **Pressed choice.** `aria-pressed="true"` keeps the white surface, adds a wine border and `inset 0 0 0 1px var(--wine)`, and colours the title wine; the kind dot fills wine with a 3px white inner ring. Source: `style.css`.
- **Totals.** A `dl` with uppercase 11px labels and 20px tabular values; leading figures reach 26px/700/`-.02em` (`.metrics-amount`, `.metrics-figure-value`, `.cash-band-value.cash-lead`). Source: `.stock-totals`, `.metrics-*`, `.cash-band-*`.
- **Pager.** Shared `Pager.tsx`: range line, rows-per-page select, page buttons, `.current-page`; 25/50/100 page sizes on the branch tray. Source: `Pager.tsx`, `style.css`.
- **Sticky rails.** The right rail sticks under the bar (`top:72px` via `--closing-sticky-top`) or at `top:16px`; the action bar sticks to the bottom with `0 -2px 10px #2421240D`. Source: `.closing-rail`, `.pos-cart`, `.closing-bar` (`closings.css`, `point-of-sale.css`).
- **Settlement balances strip.** `.closing-balances` is a 3-column grid (`repeat(3, minmax(0,1fr))`, 12px gap; 1 column under 767) of 44px `button.closing-balance` cells, each with 11px uppercase muted label, 16px tabular value, 12px detail and tone (`neg #991515`, `pos #047857`, `zero muted`, `mixed #805400`). `aria-pressed="true"` paints `tint`, wine border and `inset 0 0 0 1px var(--wine)`. Each balance names the tab it opens. Source: `.closing-balances` (`closings.css:213`), `closingBalanceStrip` (`model.ts:1180`).
- **Settlement tabs and panels.** `.closing-tabs` is a 44px tablist with 3px bottom bar; active = `tint`, wine text and bottom border; each tab may carry a tab marker stating a difference in words (`-.closing-tab-marker` in `#FFF0F0`/`#FFDAD6`/`#991515`). Panels are white 4px-radius blocks with `.closing-panel-head` (wraps at 767px, muted note drops to its own line); `.closing-caja-grid` splits Caja/Fondo into two columns above 1199px, stacked below. Source: `closings.css`.
- **Decision actions and rejection.** `.closing-decision-actions` is a 12px grid of 44px controls: primary `Aceptar y cerrar la rendición`, secondary reject toggle with `#FFDAD6` border and `#991515` text (`Rechazar la propuesta` / `Rechazar la corrección`), and the motive panel `.closing-motive` (`#FFF0F0` fill, `#FFDAD6` border, `#CCAAAA` textarea, red disabled set on its confirm). The shared `ConfirmModal` is the target for rejection-with-motive (T7): the action stays disabled until a nonempty motive, and the refusal is stated with the server's own words. Source: `closings.css`, `ClosingDecision.tsx`, `ConfirmModal.tsx`.
- **Rounds timeline.** `.closing-rounds` is a grid of `page`-filled 4px cards, each with a round head and state tag (`Por decidir` warn, `Aceptada` ok, `Rechazada` short), `muted` 11px sender/date lines, and a `tint` left-ruled motive (`border-left: 2px solid var(--wine)`). Source: `.closing-rounds`, `.closing-round-motive` (`closings.css`).
- **Corrections tab.** Only offered when the closed settlement carries a correction. `.closing-correction` shows a pending correction with `closingCorrectionStatusLabels.proposed` (`Espera la decisión de la sucursal`), read-only preview table (`Ahora / Quedaría / Cambio`), summary identities including `Caja esperada`, `Caja contada con la corrección`, `Diferencia`, `Comisión del período`, `Fondo que queda en la caja`, `Te llevás al Almacén`, and the accept/reject actions; accepted corrections list signed vs corrected values with a delta column. Correction form and live review live in the shared wide drawer (`.ui-drawer-wide`, 700px). Source: `closings.css`, `ClosingDecision.tsx`.
- **Read-only notice.** `.closing-readonly` is a white bordered 13px line stating why the screen cannot act; `.closing-readonly-notice` is the `tint` left-ruled 12.5px summary. Source: `closings.css`.
- **Overlay primitives.** `overlay.css`: backdrop `rgb(36 33 36 / 45%)` with 24px padding (12px at 767px); drawer full-height at `min(440px, 100%)`, wide `min(700px, calc(100% - 32px))`, `border-left`, `0 20px 50px #24212433`, `page` footer; modal `min(400px, 100%)` at 6px radius, `0 16px 48px rgb(0 0 0 / 20%)`, 24px padding, danger action `#991515`/`#FFF0F0`; at 767px drawer/modal full width, modal padding 16px and actions stacked 100%. `Drawer.tsx`/`ConfirmModal.tsx` use `useDialogFocus` (focus trap, Escape, focus return); entry motion disabled under reduced motion. The period picker uses this modal family with a search field and list in the body; the cash movement correction uses the drawer family. Source: `shared/ui/overlay.css`, `Drawer.tsx`, `ConfirmModal.tsx`, `useDialogFocus.ts`.
- **Keyboard legend.** `kbd` = 11px, `2px 6px`, 3px radius, white fill, `border` edge with a `2px` bottom border, `muted` label. Source: `kbd` (`closings.css`).
- **Notices.** One quiet tint line (`.stock-kind-line`, 12.5px wine on tint, 6px radius) or the warm action summary (`#FFF9EF` fill, `#E7D6B7` edge, `#91621E` icon) — never a second full-width banner competing with the work. `.cash-frozen` is an amber card with a wine left rule; `.cash-problem` and `.closing-problem` use the shortage pair with a retry button. Source: `style.css`, `transfer-actions.css`, `closings.css`.
- **Cash workspace.** `.cash-workspace` is a 16px flex column with a 22px/700/`-.015em` `h1`, a 13px `muted` lede capped at 70ch with its `<strong>` in ink, and a 12px `muted` note. `.cash-section-title` is 12px/600 `muted` uppercase with `.04em`. `.cash-period` is a white 8px-radius bar: `.cash-period-field` grid (6px gap) whose select is `min-height:44px; min-width:240px`, beside `.cash-provenance` pill (7px `#047857` dot, `page` fill, `--border` edge, 999px radius) and `.cash-period-note` on its own line. At 820px the period stacks. Source: `style.css:1075–1098`.
- **Cash figure band and ledger.** `.cash-band` is a four-column 8px-radius grid joined by the 1px `page` seam, each cell white `16px 18px` with a 12px `muted` `dt` and a 22px/700/`-.02em` tabular `dd` (lead cell 26px). Direction carries color and sign: `.cash-out #BA1A1A`, `.cash-in #047857`, `.cash-lead wine`. `.cash-columns` is `minmax(0,1fr) minmax(0,372px)` with 20px gap; `.cash-panel` is white 1px border, 8px radius, soft shadow; `.cash-table` is 13px with `10px 8px` cells and `.cash-when` muted nowrap; `.cash-caption` names the ledger. `.cash-fix` is a 44px quiet underlined action that disables with `.cash-reason` beside it; `.cash-kind` badges spell out Gasto/Aporte/Recaudación/Corrección/Devolución with their pairs. `.cash-form` is an 8px grid with 44px inputs and a 3-way `.cash-kinds` segmented set. `.cash-frozen`, `.cash-truncated`, `.cash-empty` state the frozen branch, the 500-row truncation and the empty book. Source: `style.css:1075–1290`.
- **Metrics workspace.** `.metrics-workspace` lays out `.metrics-topline` (title + provenance stamp + period select, 240px min), `.metrics-figures dl` as four hairline-separated figures (26px/700 tabular values, `24px` left padding), `.metrics-today-line` as a 96px label column plus five 18px readings, `.metrics-bottom` as collection mix (`metrics-mix` bars 6px tall, wine fill) and ranking table side by side, and `.metrics-scrap` as a wrapped strip. No cards: blocks are separated by hairlines. At 1100px four figures fold to two and bottom stacks; at 767px figures stack and mix bars hide. Source: `style.css:930–1064`.
- **Branch decision screen.** `.closing-decision` is the branch's read-only offer + decision: heading with `closing-status` tags, scope line (`closing-tag.period`, `Sucursal congelada`, `Propuesta n de m`), balances strip, tabs (`Caja`, `Chatarra`, `Correcciones` only when a correction exists), read-only panels `Qué cambia si aceptás`, `Caja y pago`, `Observación del Almacén` in the Caja tab; `Fondo de compras` and `Materiales rendidos` in the Chatarra tab; and the `.closing-layout` grid `minmax(0,1fr) 360px` with `Tu decisión` aside and `Rondas de esta rendición` below it. Tabs hide non-active panels with `hidden`. Source: `closings.css:397–425`, `ClosingDecision.tsx`.
- **Kind mark.** `.cash-kind` is a badge, not a control: `2px 6px`, 3px radius, 11px uppercase, one pair per kind: gasto `#FFF0F0`/`#FFDAD6`/`#BA1A1A`, aporte `#ECFDF5`/`#A7F3D0`/`#047857`, recaudación `#FFFBEF`/`#E8CF86`/`#805400`, corrección `tint`/`#D9B3C1`/wine, devolución inherits gasto pair. The label is always written; color never carries meaning alone. Source: `style.css:1158–1166`.
- **Document code.** A code a person reads aloud or types (`C-2-000003`, `GAR-000123`, proforma/ledger codes) is set in the monospace stack at 12.5px/600 in wine, inside a 3px-radius white button when it is also the way in. Now used in `warranty-cases.css`, `stock-entry.css`, `ledger.css`, `proformas.css`, `wholesale-*`, `warehouse-transfer-audit.css`. Source: `.warranty-open`, `.warranty-doc`, `proformas.css`.
- **Work list and detail.** The warranty tray's shape: filter bar (phase tabs as 44px `aria-pressed` buttons + a labelled select) over a table, with the detail panel on the right in one column and stacked on narrow screens. The active row is `tint` with `inset 3px 0 0 var(--wine)` — the same marker `closings.css` uses for a row that needs the reader. Source: `.warranty-filters`, `.warranty-row.active`, `.warranty-detail` (`warranty-cases.css`).
- **Status pill family.** Four named pills, one per state, each 999px at 11px/600: `quiet` (`page`/`muted`/`border`), `wine` (`tint`/`wine`), `ok` (`#ECFDF5`/`#047857`/`#A7F3D0`), `warn` (`#FFFBEF`/`#805400`/`#E8CF86`); `short` (`#FFF0F0`/`#991515`/`#FFDAD6`) covers rejection/refusal. The label is always written. Source: `.warranty-pill`, `.closing-tag`, `.closing-state`.
- **Timeline marker.** `.warranty-timeline` marks each fact with a 50% dot on a `border` line; the fact that closes the case (`[data-kind="release"]`) paints the dot wine and adds the `0 0 0 3px var(--tint)` halo. Source: `warranty-cases.css:90–100`.
- **Mobile shell.** At `767px` the sidebar and top bar disappear for a `390px` column with a sticky mobile header and bottom nav; `Ingresos` is the third destination and the bar is `min-height:64px`. Closing screens reserve `--closing-bar-room: 140px` and keep every pager/drawer/table control at 44px. Source: `style.css:161–220`, `stock-entry.css:59–61`, `closings.css`.
- **Table on narrow screens.** At `600px` the head is clipped to a screenreader-only element and each row becomes an 8px-radius card with `data-label` cells; the closing count/material sheet does the same via CSS only at 767px. Source: `stock-entry.css:63–71`, `catalog-prices.css:108–122`, `closings.css`.
- **Seam band.** A grid of equal cells whose `gap:1px` on a `--border` background is the divider, so no cell draws its own edge. Each cell white with `16px 18px` or `16px 20px` padding, an 11–11.5px `muted` label above and a 22px/700/`-.02em` tabular figure below; the leading cell may reach 26px; folds from four columns to two at 1023px. Source: `.metrics-band` (`style.css`), `.consolidated-figures`, `.warranty-desk-figures`.
- **Pressable figure.** The seam band's cell becomes a control when the figure is the filter: 44px min, hover `page`, `aria-pressed="true"` paints `tint` with `inset 0 0 0 2px var(--wine)`. Source: `.warranty-desk-figure` (`warehouse-warranty.css:14–24`).
- **Read-only declaration.** A screen that cannot act says so once, in a pill, and then never paints an action: `.consolidated-readonly` / `.ledger-readonly` white 999px pill with `border` edge and 12px `muted` text beside the `h1`. Source: `metrics-consolidated.css:21–23`, `ledger.css`.
- **Transfer/family forms.** Transfer stages share white panels, `page` table heads, 44px controls and sticky confirmation footers; creation uses the 587-line modal sheet with sticky table head 30px (10.5px label) and `.creation-shadow` `0 -6px 12px #2421240A`; the transfer acta prints without controls and folds facts into two rows at 900px; review/receipt keep `0 16px 48px rgb(0 0 0 / 20%)` and the matched/different pairs. Source: `transfer-creation-modal.css`, `transfer-acta.css`, `transfer-review.css`, `transfer-receipt.css`, `transfer-decision.css`, `TransferUnifiedReconciliation.css`.
- **Proformas, ledger, wholesale.** `proformas.css` pairs a quote document with a right rail and uses monospace document codes; `ledger.css` is a read-only chronological ledger with filter bar, item cards and pager; `wholesale-*.css` reuse panels, picks, tables and the collection preview tint. None adds a color beyond the tables above. Source: `features/proformas/proformas.css`, `features/ledger/ledger.css`, `features/wholesale/wholesale-businesses.css`, `features/wholesale/wholesale-sale.css`.
- **Branch card.** `.consolidated-branch` is a white 8px-radius card with a `page` head (14px 20px, name + branch age), the seam band as its figures, a foot of secondary facts at 12.5px `muted` with numbers in wine, and one detail button. An idle branch states words where the others state numbers (`.idle`), in 15px/600 `muted` — never a zero. Source: `metrics-consolidated.css`.

## Defects found
- `var(--ink)` is referenced in `features/closing/closings.css`, `features/warranty/warehouse-warranty.css:21,33` and `features/wholesale/wholesale-businesses.css`, and no stylesheet declares `--ink`; those rules inherit instead of painting `#242124`. Artboards must declare `--ink: #242124` when they use it, as the earlier artboards did, and never rely on the dangling reference.
- `warranty-cases.css:57` sets a `3px` radius on a button where the product's controls use `4px`; recorded as an inconsistency, not a token.

## Sync history
- 2026-11-20 — first sync; 16 stylesheets, 69 colors.
- 2026-11-22 — sync after Caja work; no token change; `.cash-*` documented.
- 2026-11-23 — sync after metrics work; no token change.
- 2026-12-04 — sync added consolidated metrics, warranty tray and warehouse warranty desk; added monospace family, two rings, one letter spacing, two layout custom properties, two breakpoints.
- 2026-12-19 — full re-scan of 32 stylesheets; stale paths fixed; 20 files → 32 files; colors 69 → 64; sizes 16 → 19; shadows 11 → 17 plus `none`; motion section added; branch decision, metrics, cash, overlay and ledger/proforma/wholesale/transfer components documented; `var(--ink)` defect widened to three files.

## Artboard self-check
### `design/rendiciones-sucursal/` (2026-12-19)

Run on the five boards after they were written, by extracting every `#hex`, `rgb()`, `font-family`, `font-size` and `border-radius` from the `<style>` blocks and comparing them with the tables above, then rendered in headless Chromium at 1440 px (01–04) and 390 px (05), with a 390 px and 320 px overflow walk and interaction checks for filters, tabs, row selection and reject modals.

- **Colors**: 27 literal representations across the five boards, all in the system set (no value outside the tables). The boards use `--wine`, `--hover`, `--tint`, `--page`, `--border`, `--muted`, `--ink` (declared locally as `#242124` because the source's `var(--ink)` is dangling), `--surface`, the three status pairs, the disabled set, `#D9B3C1`, `#CCAAAA`, `#2421240D`, `#24212433`, `rgb(36 33 36 / 45%)` and `rgb(0 0 0 / 20%)`.
- **Fonts**: `Inter,sans-serif` for the body (the declared generic, since an artboard may not load `@fontsource/inter`) and `ui-monospace,SFMono-Regular,Menlo,monospace` for `#128`-style document codes only. No external URL, no downloaded font, no image.
- **Type sizes**: `10`, `10.5`, `11`, `11.5`, `12`, `12.5`, `13`, `14`, `15`, `16`, `17`, `18`, `22` px — all in the 19-size scale above.
- **Radii**: `0`, `3`, `4`, `6`, `8`, `999` px and `0 4px 4px 0`; all in the set above.
- **Shadows**: `0 1px 2px #2421240D`, `inset 0 0 0 1px var(--wine)`, `inset 3px 0 0 var(--wine)`, `inset 3px 0 0 var(--wine), 0 1px 2px #2421240D`, `0 16px 48px rgb(0 0 0 / 20%)`, `0 20px 50px #24212433` — all source values. A non-system `0 0 0 2px var(--wine)` focus shadow initially added to 01–03 was removed.
- **Deviations fixed before reporting** (each observed in a render, not assumed): the dense tray rows grew to 56 px because the 44 px link sat inside padded cells; fixed to one 45 px row height across all 25 rows with the two-line decision cell fitting inside it. The sidebar active destination lacked its 2 px wine left marker because `nav.links button` outranked `.active`; fixed with `nav.links button.active`. In 05 the search field had only a hidden label (consistency FAIL `field-label`) and the period text collided with the status pill at 320 px (`collide`); both fixed, and the controls kept 44 px. In 04 the modal stages clipped the footer of the picker and the reject-proposal modal; stages grew to 700 px and the period options were repaired so their small print no longer overflowed its 44 px row. In 03 a leftover wrapper after removing duplicate decision controls was cleaned and every `dl.summary` child re-checked as a `DIV`.
- **Checked clean**: no horizontal overflow at 1440 px in 01–04 or at 390 px in 05 (0 px scroll delta); all 25 tray rows share one fixed height; row click in 01/02 swaps #128 and the closed-correction #127; tabs and balances sync; 04's search filters the period list and reports the empty-search state; 05 has 21 visible controls all ≥ 44 px, filters collapsed on load and detail full-screen. The artboards are internal operations screens, not marketing sites: the design-taste `gate.mjs` requires an armed build (`.taste-skill`, unavailable inside the allowed edit surface) and targets marketing pages; `consistency.mjs` reports marketing-only findings (`no-visual`, `copy-headline`, `copy-actions`, `text-contrast` 7:1 on `--muted`, hero/nav/CTA, card nesting) alongside PASS on `a11y-name`, `field-label`, `heading-order`, `tabindex`, `focus-ring`, `skip-link`, `lang`, `page-meta`, `contrast` and `tap-size`; `copy-lint.mjs` reports 0 FAIL and one `copy-stat-strip` WARN kept because the numbers are the product's own filter counts and counted unit rows, not marketing KPIs.
