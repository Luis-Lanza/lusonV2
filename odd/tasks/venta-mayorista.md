# Wholesale sale in the warehouse (venta mayorista)

The warehouse sells batteries to a business at a wholesale price it sets in its own catalogue,
keeps one current account per business, and prints a Carta sheet for the sale. It is a document
of its own: never a branch sale, never a branch's money. Base `master` = `a0c5e87`.

## Specs

- **S1. A document of its own.** «bien, el almacen debe pode hacer una ventas mayoristas» and
  «luego esto guardarse en sistema tambien» — a wholesale sale is a **new document of its own**,
  issued by the warehouse (location `1`) to an external business. It is never a branch sale: it
  does not live in `sales`, `sale_lines` or `sale_units`, it carries no `branch_sequence` and no
  `warranty_number`, it has no route under `/api/sales`, it never appears in any branch's history,
  and it shares no screen, guard or report with the point of sale. The existing guard that
  prevents it stays untouched: `admit_sale()` refuses any sale from location `1`
  (`migrations/025_sales.sql:51`, SQLSTATE `LV001`), so a wholesale sale **cannot** be a `sales`
  row without breaking a rule that is already proven.
- **S2. The wholesale price lives in the catalogue and the branch never sees it.** «en catalogo
  debemos modificar porque actualmente se puede asignar precio a las sucursales. Pero ahora tambien
  debe poder asignarse precio mayorista, este precio no lo pueden ver las sucursales.» One price
  per **sellable battery** — the unit is the `catalog_entries` row of `kind = 'battery'`, exactly
  as the branch price list does (`migrations/026_branch_prices_by_battery.sql`) — stored beside
  `branch_prices` and administered only by the warehouse. **No floor and no comparison** with any
  branch's `min_price` or `suggested_price`: «este precio lo decidira el propio almacen». The
  surfaces that are branch-facing today must keep **excluding** it exactly as they do now, and no
  branch-facing response, screen, PDF, ledger row or log line may carry it:
  - the counter catalogue, `GET /api/sales/sellable` (`suggested_price`/`min_price`,
    `internal/sales/store.go:806`, `internal/httpapi/sales.go:1135-1136`);
  - the quote catalogue, `GET /api/proformas/catalog` (`suggested_price`/`min_price`,
    `internal/httpapi/proformas.go:602-603`);
  - the branch price matrix, `GET /api/catalog/prices`
    (`internal/httpapi/branch_prices.go:297-298,339-340`).
  That third one is also where the price is born: its read is already warehouse-only
  (`pricing.warehouseAdmin`, `internal/pricing/pricing.go:207-209`) and a branch receives
  `403 forbidden` (`internal/httpapi/branch_prices.go:102`), so the amount travels only through
  reads a branch can no longer ask for.
- **S3. The price is frozen at sale time and the sale has no price field.** «El del catálogo es el
  precio; no se toca al vender» — the sale **copies** the stored amount into its line when it is
  issued and leaves it frozen, exactly as `sale_lines.min_price` is frozen by `apply_sale_line()`
  (`migrations/025_sales.sql:102-149`): a later catalogue change never rewrites an issued sale.
  The sale **has no price field**: the request body admits no `unit_price`, `price`, `min_price`,
  `suggested_price` or `total`, and naming any of them is `invalid_request`, with the token-exact
  decoding the other verticals already use. That absence is a rule and is tested as one: there is
  no way to write a sale's price by hand.
- **S4. Without a wholesale price there is no wholesale sale.** A battery without a wholesale
  price **is not sellable wholesale**: it does not appear in the wholesale catalogue, and naming
  it is refused with the code the product already publishes for the same cause (`not_priced`,
  `docs/proformas.md`). It is never sold at zero nor at a branch's price.
- **S5. Batteries only.** L3: «Solo baterías». What is sold wholesale is what is
  `catalog_entries.kind = 'battery'`. Other products (`kind = 'other'`), used batteries
  (`used_battery_stock()`, `migrations/071_used_battery_stock.sql`), scrap, materials and supplier
  offers stay out; a line naming anything else is refused.
- **S6. The sale names a business from the registry, never a hand-typed recipient.**
  «la venta mayorista debe asignarse a un cliente/negocio/tienda, a la que se se este vendiendo» and
  «Ficha guardada: nombre, teléfono, documento, dirección — se elige al vender». The header carries
  the **id of a registered business**; a free-text recipient is refused as `invalid_request`. The
  free-text customer of a branch sale is not reused (`sales.customer_name`/`customer_phone`/
  `customer_document`, `migrations/025_sales.sql:25-27`): there the name belongs to one sale, here
  the business is a record that accumulates a balance across sales. An unknown business is
  `invalid_request`; a retired one is refused naming its id, like the `retired_branch` of
  `docs/branch-prices.md`.
- **S7. The business registry.** «Ficha guardada: nombre, teléfono, documento, dirección — se elige
  al vender». A record is a name, a phone, a document and an address, with the bounds the schema
  already uses for a sale's customer: a mandatory name of `1..120`, optional phone and document of
  up to `40` each (`migrations/025_sales.sql:25-27`), and an optional address of up to `200`
  (`migrations/031_sale_unit_serial_warranty.sql:25-26`). It is created, edited and **retired**. A
  business with sales is never deleted, only retired, and the database enforces it with the same
  "replaced, never deleted" guard that protects the price list (`reject_branch_price_deletion()`,
  `migrations/024_branch_prices.sql`). Retirement is **refused** while the business's outstanding
  balance is not zero: the refusal names its id and its balance, in the same shape as the other
  refusals of this document, because retiring it would leave its debt with no door to be collected
  through (Resolved 9.1, L9). A business with a zero balance is retired normally, and its history
  stays readable. The registry shows each business's **outstanding balance** (S10).
- **S8. The stock that falls is the warehouse's, in the same transaction.** «Al hacer la venta
  mayorista el stock de almacen se descuenta automaticamente.» What falls is
  `inventory_balances.existing` of **location `1`** and of no other location, per sold variant (the
  polarity is what holds stock, `migrations/001_data_foundation.sql:26-33`), under the balance row
  lock and inside the document's own transaction, with the guards `apply_sale_line()` already
  applies to a branch sale: never below zero, never below `reserved`, and `reserved` is never
  written (`migrations/025_sales.sql:102-149`). Selling more than the warehouse holds is refused
  with the code that already exists, `insufficient_stock`. A refused sale writes nothing: no
  header, no line, no stock movement.
- **S9. Its own series, and the paper's file name derived from it.** «luego esto guardarse en
  sistema tambien». A wholesale sale has **its own numbering**, distinct from a sale's number
  (`<branch>-<six digits>` and its `warranty_number`, `docs/sales.md`) and from a quote's
  (`PF-<origin>-<six digits>`, `docs/proformas.md`). The proposed shape is
  `VM-<location>-<six digits>` (the warehouse's first document: `VM-1-000001`), allocated by the
  database under the location lock from the document's own history, following
  `admit_proforma()` exactly (`migrations/086_proformas.sql:165-173`): the client never chooses and
  never influences the correlative. The paper's file name is derived from that number and is
  ASCII: `venta-mayorista-VM-1-000001.pdf`, like `proforma-<number>.pdf` and
  `garantia-<number>.pdf`.
- **S10. Collections and debt.** «Puede quedar a deber: cada negocio acumula saldo (cuenta
  corriente)» and «Cobros parciales: cada pago baja el saldo». The sale is created with the amount
  collected on the spot — `collected`, which may be `"0.00"` — and the rest becomes that business's
  debt. A later collection is registered with a date (the database's clock), a payment method and
  an amount; the method uses the vocabulary the product already has (`cash`, `card`, `transfer`,
  `docs/sales.md`), without `mixed`, because a collection is one payment. Any amount may be
  collected at any time as long as it does not exceed the **outstanding balance of the sale the
  collection names** — a collection names its sale, so the sale, the paper and the business agree
  and nobody has to invent an allocation across documents. `balance = total − collected`, per sale,
  and a business's balance is the sum of its sales. The amount must be greater than zero.
- **S11. Debt never blocks a sale and never falls due.** «Se puede vender siempre, aunque deba» and
  «Sin vencimiento: solo el saldo». There is no credit limit, no due date, no late fee, no debt
  ageing and no refusal for owing. A wholesale sale is refused only for a missing wholesale price
  (S4) or for the warehouse's stock (S8).
- **S12. The wholesale money is apart.** «Aparte: no toca la caja ni las métricas de ninguna
  sucursal». Neither the sale nor its collections enter a branch's cash, a branch's closing, a
  branch's metrics, the ledger, or the till expectation of any branch. The **negative** assertions a
  test must observe, before and after issuing a wholesale sale and registering a collection:
  `branch_cash_movements`, `branch_fund_movements`, `branch_closings` and the `closing_*` tables
  stay identical; `GET /api/metrics` of every branch and the consolidated metric stay identical;
  `GET /api/closings/cash-ledger` stays identical; and `GET /api/ledger` gains no row and no new
  `kind` — the ledger's set stays `sale`, `purchase`, `transfer`, `settlement`, `cash`,
  `adjustment`, `stock_entry`, `fund` (`docs/ledger.md:60`). No branch sale, no return and no
  warranty is written either, and no branch's counter catalogue changes.
- **S13. No warranty and no serial numbers.** «Solo papel de venta: sin garantía, sin seriales, con
  cantidades». There is no unit table, no serial column, no warranty term, no warranty number and
  no certificate route. A line carries a **quantity**, never one record per piece.
- **S14. Cancellation with a motive, which restores the stock and cancels the debt.** «Sí, con
  motivo, y el stock vuelve al almacén». Cancelling requires a motive (`1..200` characters after
  trimming, the bound a quote is already voided with, `docs/proformas.md`); it returns the quantity
  to the warehouse's `inventory_balances.existing` in the same transaction (without touching
  `reserved`) and leaves that sale's pending debt at zero. A cancelled sale does not disappear: it
  stays visible with its motive and its paper stays downloadable, exactly as a voided quote does. It
  is cancelled once. It is **refused** when the sale already has collections registered, because
  this vertical does not model refunds: the money would have to leave a till, and a wholesale sale
  has no till of its own and touches no branch's (S12), so a refund needs a vertical that does not
  exist. That is an explicit v1 limitation, with its reason, and it is recorded as a Follow-up.
- **S15. The paper.** «ademas de generar un PDF con el detalle de la venta mayorista (considerando
  los modelos actuales que tenemos, revisa en engram como implementamos el disenio de los PDFs
  actuales)». A **Carta** sheet built on the shared vocabulary of `internal/paper` (`paper.Sheet`,
  `MarginMM`, `ContentWidthMM`, `paper.RegisterLogo`/`DrawLogo`, `paper.TableHead`,
  `paper.RowFill`, `paper.Totals`, `paper.Row`, `paper.Sanitize`, `paper.FitText`,
  `internal/paper/paper.go`) — no new geometry and no second palette. It carries: the business's
  data (name, phone, document, address); the line detail (quantity, unit price, subtotal); the
  total; what was collected and the outstanding balance; the wholesale series number; and the
  issuer, which is the warehouse (`locations.name` of location `1` is `Almacén`,
  `migrations/001_data_foundation.sql:2-5`) with the account that registered the sale (`Usuario:`,
  as the certificate does, `docs/sales.md`). It carries **one** explicit legend, and the tests pin it
  literally: `Este documento no es una factura fiscal ni un comprobante de venta.` (the copy the
  product already uses, `internal/proforma/sheet.go:31`). It carries **no warranty wording at all**:
  no «sin garantía» box, no title for one and no second line about the warehouse stock and a
  branch's cash and metrics. That absence is a rule, pinned by a test (L25), so that no later reader
  re-adds copy "for protection". It is served as a download with `Content-Type: application/pdf`,
  `Content-Disposition: attachment; filename="venta-mayorista-<number>.pdf"`, `Content-Length`,
  `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; a renderer failure is
  `503 service_unavailable`, because the paper is the whole document or nothing.
- **S16. The money.** Amounts as a **canonical decimal string** end to end (`"96000.00"`), stored in
  `numeric(12,2)`, summed in **integer cents** in Go (`centsOf`/`moneyFromCents`,
  `internal/sales/sales.go:736-781`) and never in floating point; a JSON number where an amount
  belongs is `invalid_request`. On the paper it is printed in the product's presentation format,
  `Bs 1.234,56`, with two decimals (`internal/proforma/proforma.go:47-54`).
- **S17. Only the warehouse account.** «bien, el almacen debe pode hacer una ventas mayoristas». All
  of this — the wholesale price, the business registry, the sales, the collections, the
  cancellations and the paper — belongs to the warehouse administrator and to nobody else: the
  predicate that already exists, account `1` at location `1` with the password already changed
  (`warehouseAdmin`, `internal/pricing/pricing.go:207-209`; the identical copies in
  `internal/closings/closing.go:994`, `internal/stockentries/entry.go:147` and
  `internal/proformas/store.go:54-59`). A branch account is refused with **the same refusal it
  already receives** on these surfaces: `403 forbidden` through the vertical's `ErrForbidden`
  (`internal/httpapi/branch_prices.go:102`), never a new home-made guard, never a role, a flag or a
  second condition. Authority always comes from the session, never from the body. A session that
  still must change its password is refused as well. And the screens are not the branch's: there is
  no branch navigation entry (`apps/web/src/navigation.ts`), and a branch that reaches the hash
  receives the backend's same `403`.

## Tasks

- [x] **T1 — Schema.** The migrations after `087_proforma_guards.sql`: the wholesale price per
  battery beside `branch_prices` (with the scope and "replaced, never deleted" guards of `024`), the
  business registry (record, retirement and no-delete), wholesale sales with their own series, lines
  with quantity and a frozen price, collections and their balance, immutability and single
  cancellation; money as `numeric(12,2)` like the rest of the schema. Specs: S2, S3, S6, S7, S8, S9,
  S10, S13, S16. Route: `apps/api/migrations`. Commit: 8dfe1f5.
- [x] **T2 — Wholesale price in the catalogue and exclusion on the branch side.** Read and write of
  the wholesale price in the price vertical, with the warehouse authority that already exists, plus
  the test that the three branch surfaces of S2 still do not publish it. Specs: S2, S3, S4, S17.
  Route: `apps/api/internal/pricing`, `apps/api/internal/httpapi`,
  `apps/api/docs/branch-prices.md`. Commit: 04876fa.
- [x] **T3 — Businesses and balances.** Domain and contract of the business record and its
  outstanding balance; contract document in `apps/api/docs/`. Specs: S6, S7, S17. Route: new domain
  vertical + `apps/api/internal/httpapi`. Commit: 7b9cb30.
- [x] **T4 — The wholesale sale, with its collections.** Creation with the warehouse stock decrement,
  its own numbering, the partial collections against the sale's balance, and cancellation with a
  motive (refused once collections are registered); HTTP contract and document. Specs: S1, S8, S9,
  S10, S11, S12, S13, S14, S17. Route: the same domain vertical +
  `apps/api/internal/httpapi`. Commit: 3f44d21.
- [x] **T5 — The paper.** A Carta renderer on `internal/paper` with the business's data, the detail,
  the total, what was collected, the balance, the series and **one** fiscal legend; no warranty
  wording at all, with that absence pinned by a test; download with its file name. Specs: S15, S9,
  S16. Route: paper package + `apps/api/docs/`. Reopened by L25, closed by the commit that removes
  the «sin garantía» box. Commit: 1168cee, 29d0bc8.
- [x] **T6 — Web: the wholesale price in the catalogue.** The wholesale price is entered as a
  third field in the unfolded row, beside «precio mínimo de venta» and «precio sugerido de venta»,
  and assigned by a «Ventas por mayor» checkbox in the same destination list as the branches —
  always present, drawn exactly like a branch entry, unticked meaning untouched — with the branch
  destinations left exactly as they are today and carrying no trace of the wholesale amount; not a
  new screen, not a new tab and no new navigation entry. Specs: S2, S3, S4, S12. Route: `apps/web`
  (`CatalogPrices.tsx`, `catalogPricesAPI.ts`, `catalogPricesModel.ts`). Commit: 789fa85.
- [x] **T7 — Web: the wholesale sale screen.** Choose the business, build lines with a quantity (no
  price field), choose how much is collected now and issue. Specs: S5, S6, S8, S10, S11.
  Route: `apps/web` (new screen + `navigation.ts`). Commit: 3e61164.
- [x] **T8 — Web: businesses, balances, collections and history.** Create and edit the record, list
  with the balance, collections per sale, and a history with the paper and the cancellation.
  Specs: S7, S10, S11, S14. Route: `apps/web` (new screens + `navigation.ts`).
  Commit: 091305d, 18cf2ad.
- [x] **T9 — Independent verification.** Against a real stack, with the negative assertions of S12
  and the absence of a price field of S3. Specs: all. Route: verifier. Commit: f7c4020.

## Follow-up

- **Refunds of a wholesale sale that already has collections.** v1 refuses to cancel that sale (S14)
  because it cannot give the money back: a refund needs a till, and this vertical has none and does
  not touch a branch's (S12). A refund, a partial return of goods, or a credit note for the business
  is a future vertical, not an exception to this one.
- **A collection receipt of its own.** A paper for a payment a business makes against its debt — a
  **collection receipt** — is a candidate vertical and explicitly **not** part of this one: v1 prints
  the wholesale sale's Carta sheet only (S15), and a collection paper would be a second document with
  its own numbering and its own legends (Resolved 9.2, L9). It is not an exception to this document
  but a paper that does not exist yet.
- **An end-to-end spec of the wholesale catalogue price.** The Playwright spec of that screen —
  T6's neighbour of `apps/web/e2e/catalog/prices.spec.ts` — was not written, because it needs the
  real stack, so the end-to-end proof of the catalogue screen belongs to T9, not to T6.

## Log

- **L1** (verbatim, original request): «bien, el almacen debe pode hacer una ventas mayoristas, a un
  precio diferente del registrado en catalogo, este precio lo decidira el propio almacen.

  en catalogo debemos modificar porque actualmente se puede asignar precio a las sucursales. Pero
  ahora tambien debe poder asignarse precio mayorista, este precio no lo pueden ver las sucursales.
  Al hacer la venta mayorista el stock de almacen se descuenta automaticamente.

  Entoneces la venta mayorista debe asignarse a un cliente/negocio/tienda, a la que se se este
  vendiendo. y luego esto guardarse en sistema tambien, ademas de generar un PDF con el detalle de
  la venta mayorista (considerando los modelos actuales que tenemos, revisa en engram como
  implementamos el disenio de los PDFs actuales)

  exploremos haber que datos mas necesitamos, y si entendiste lo que tenemos que hacer. Explora y
  dime lo que ves sin tanto tecnisismo»
- **L2** (verbatim, the human's answers by question): wholesale price → «El del catálogo es el
  precio; no se toca al vender»; the business being sold to → «Ficha guardada: nombre, teléfono,
  documento, dirección — se elige al vender»; warranty and serial numbers → «Solo papel de venta:
  sin garantía, sin seriales, con cantidades»; how it is collected → «Puede quedar a deber: cada
  negocio acumula saldo (cuenta corriente)»; where the wholesale sale's money counts → «Aparte: no
  toca la caja ni las métricas de ninguna sucursal»; can a wholesale sale be cancelled? → «Sí, con
  motivo, y el stock vuelve al almacén».
- **L3** (verbatim, four follow-up answers): collections → «Cobros parciales: cada pago baja el
  saldo»; debt → «Se puede vender siempre, aunque deba»; due date → «Sin vencimiento: solo el
  saldo»; what is sold → «Solo baterías».
- **L4** (the tension of L1 against L2, resolved and never silenced). L1 says the sale goes «a un
  precio diferente del registrado en catalogo, este precio lo decidira el propio almacen»; L2 says
  «El del catálogo es el precio; no se toca al vender». They are the same rule read twice: the
  warehouse decides its wholesale price **in the catalogue** — that is where the price of its own
  that L1 asks for lives, and that is where no branch sees it (S2) — and the sale always uses that
  stored value (S3). That is why the sale **has no price field**, and S3 writes the absence
  explicitly so that no later reader re-introduces an editable price "because L1 asked for one". If
  the warehouse wants another price it changes it in the catalogue and the next sale goes out with
  it; issued sales are never rewritten.
- **L5** (exploration evidence, with `path:line`). Nothing about a wholesale sale exists in the repo
  (a search for `mayorista|wholesale` under `apps/` finds nothing outside one test name and this
  folder), and there is no business registry either: a sale's customer is free text in
  `sales.customer_name`/`customer_phone`/`customer_document`
  (`migrations/025_sales.sql:25-27`, address in
  `migrations/031_sale_unit_serial_warranty.sql:25-26`). A sale cannot be the warehouse's:
  `admit_sale()` raises `LV001` for location `1` (`migrations/025_sales.sql:51`), and that same
  trigger allocates the correlative and the warranty number. A price cannot live in `branch_prices`:
  the `admit_branch_price` trigger refuses location `1` (`migrations/024_branch_prices.sql`) and the
  key is `(branch_location_id, catalog_entry_id)` after
  `026_branch_prices_by_battery.sql`. The warehouse does hold stock: `inventory_balances` is keyed by
  `(location_id, variant_id)` with `reserved <= existing`
  (`migrations/001_data_foundation.sql:26-33`). The per-series numbering pattern is proven in
  `admit_proforma()` (`migrations/086_proformas.sql:165-173`), the paper pattern in `internal/paper`
  with four documents already on it, the integer-cents money pattern in
  `internal/sales/sales.go:736-781`, and the warehouse authority pattern in `warehouseAdmin`
  (`internal/pricing/pricing.go:207-209`, copied into three more packages). The three branch
  surfaces that publish `suggested_price`/`min_price` today are the ones that must be left alone
  (S2).
- **L6** (decisions the agent took where the request left a choice, so they are not rediscovered).
  The price is frozen by copying it into the line at issue (S3); it is not re-read when printing. A
  collection names its sale (S10), so nobody has to split one payment across documents. There is no
  wholesale price floor and no comparison with a branch's list (S2): the warehouse decides. The
  proposed series is `VM-<location>-<six digits>` with the file
  `venta-mayorista-VM-1-000001.pdf` (S9), by analogy with `PF-`. The paper reuses the two legends of
  S15 literally instead of inventing new copy.
- **L7** (explicit v1 limit, with its reason). A wholesale sale with collections registered cannot be
  cancelled (S14): giving that money back would need a till this vertical does not have and cannot
  touch (S12), and there is no other way to take the money out of the system. The refusal is a rule
  and is tested; refunding the money stays a Follow-up, not a silent exception.
- **L8** (state). This document is written; it contains no code and no migration. Design boards, if
  any, are a separate deliverable and are not part of this one. Execution starts at T1 and the tasks
  are delivered as reviewable slices, not as one block. Branches, push, PR and merge are the human's.
- **L9** (the two open questions, decided; they are no longer open). **Resolved 9.1 — a business
  with an outstanding balance cannot be retired.** Retirement is refused while that business's
  balance is not zero, naming the id and the balance, in the same shape as the other refusals of
  this document, because retiring it would leave its debt with no door to be collected through. A
  business with a zero balance is retired normally, and its history stays readable. This is a rule
  of S7 and is written there, so it is reachable from the Spec and not only from this entry.
  **Resolved 9.2 — a collection prints no paper in this vertical.** The human asked for a paper for
  the wholesale sale and for none for the collection, so v1 prints the sale's Carta sheet only
  (S15). A collection paper is a second document with its own numbering and its own legends, and
  inventing one here would be inventing a requirement. It is recorded in `## Follow-up` as a
  candidate vertical.
- **L10** (verbatim, the human's refinement of where the wholesale price is edited, after reviewing
  the design boards; and what it decides): «revisa el de catalogo, ha tenemos actualmente un
  desplegable, solo se agreria uno de ventas por mayor, que siempre esta ahi. Actualmente aparecen
  sucurales. Ej: SUcursal A, Sucursal B, y las que esten creadas. Pero ahora por defecto aparecera
  ventas por mayor. enticnes?» The wholesale price is **not** a new screen and **not** a new tab: it
  is one more entry in the branch picker the Almacén's existing price screen already has, always
  present, listed first, and the selection that screen opens with. Choosing a branch shows exactly
  today's two amounts; choosing «Ventas por mayor» shows the single wholesale price. S2's visibility
  rule is unchanged by this: a branch account still cannot obtain that list or that amount. This
  changes only where the price is edited, so no Spec is rewritten and only T6 reopens.
- **L11** (verbatim, the human's correction of where that price is edited; and the decision that
  replaces L10's sentence): «mira revisa como es el catalogo y la asignacion de precios hoy». The
  human reviewed the current screen and the parent, after inspecting the code, found that L10's
  "the branch picker the Almacén's existing price screen already has" describes a picker that does
  not exist: `apps/web/src/CatalogPrices.tsx` has **no branch selector**. Its only `<select>`s are
  the Marca and Capacidad filters (`:211`, `:217`) and the page size (`:341`); the branches appear
  as chips in a «Sucursales con precio» column (`:249`) and, when a row is unfolded, as checkboxes
  inside `<fieldset className="catalog-branches">`, legend «Sucursales a las que se aplica este
  precio» (`:293-299`), sent with «Aplicar a N sucursales» (`:318`). So **one write is one
  `(min, suggested)` pair applied to N ticked branches at once** (`CatalogPriceInput`,
  `catalogPricesModel.ts:53-56`), and the wholesale price cannot ride along as a default entry of
  it. L10 keeps the human's words exactly as they were said; this entry is the correction, and the
  decision is: the wholesale price enters the price screen as a **destination selector above the
  table**, listed first and selected when the screen opens, and the other options are the branches
  that exist. Choosing «Ventas por mayor» makes the table the wholesale list: **one amount per
  battery, no floor, no suggested**, edited by unfolding the row, and that destination shows **no
  branch checkboxes**. Choosing a branch leaves **exactly today's screen**: the chips column, the
  min/suggested pair, the branch checkboxes and «Aplicar a N sucursales». Why not a checkbox inside
  the unfolded row — a reason, not an opinion: that row's write is one pair × N ticked branches,
  while the wholesale price is a single amount with no floor, so one list holding both would let a
  branch price edit rewrite the wholesale price, which S2 and S3 require to stay independent, and
  it would list among locations a destination that is not a location (S8, S12). The selector keeps
  the two lists apart. Consequence for T2: the wholesale read must **name its destination**, and it
  stays warehouse-only, so no branch response gains the amount and S2 is unchanged. T6 is reopened
  to match; no other task changes.
- **L12** (verbatim, the human's rejection of L11's selector and the model he wants instead; and
  the decision that replaces L11's): «Al desplegar una fila se abre el formulario de esa batería:
  precio mínimo de venta y precio sugerido de venta, y debajo el bloque "Sucursales a las que se
  aplica este precio", con una casilla por sucursal que muestra al lado mín ... sug ... o "sin
  precio". / Aqui esta la clave, lase las sucursales a las que se asigna y una casilla por sucursal.
  / entonces debe haber una casilla que diga ventas por mayor, como si fuera una sucursal mas, me
  entiendes o no? antes de tocar codigo dime si estas entendiento?» The human **rejected the
  destination selector above the table that L11 chose**, and then approved the restatement of the
  model he had described: «OKEY SI ESTA BIEN PA». The confirmed model, and the decision: **«Ventas
  por mayor» is one more checkbox in the destination list that already exists** — inside the
  unfolded row, at the top of the block, always present, drawn exactly like a branch entry and
  showing its own value to its right (`mín … sug …` for a branch, a single amount for wholesale, or
  «sin precio»). It is not a selector above the table, not a new screen and not a new tab: L11's
  selector is withdrawn. The row's form gains a third amount, **«Precio mayorista»**, beside «precio
  mínimo de venta» and «precio sugerido de venta»: one amount with no floor and no suggested value,
  so S2 is unchanged. **One write stays one click of «Aplicar»**: it saves the pair for the ticked
  branches and the wholesale amount when that box is ticked; **unticked means untouched**, exactly
  as an unticked branch is not touched, so unticking never deletes a wholesale price — consistent
  with the replaced-never-deleted guard the schema already has (S7, T1). The wholesale amount stays
  invisible to branches (S2) and fixed at sale time (S3): nothing in this decision changes either
  rule, only where the price is typed. Consequence for T2 and T6: the price read must now return,
  for the same row, the branch pairs and the wholesale amount, the latter only ever to the
  warehouse, while the branch-facing reads keep excluding it. T6 is reopened to match; no other
  task and no Spec changes.
- **L13** (delivery state so far). Three commits on `feat/venta-mayorista`, branched from `master`
  at `a0c5e87`: `e1aa775` this document, `475e6a6` the four design boards, `8dfe1f5` the schema
  (`088_wholesale_prices.sql` and `089_wholesale_sales.sql` with their four schema test files, plus
  the one-line table allowlist in `apps/api/internal/bootstrap/integration_test.go`). Two facts a
  reviewer needs. First, **T1 is the only task closed**; T2-T9 are untouched. Second, the slice
  totals roughly 4,020 authored changed lines across those three commits, past the ~400-line review
  slice, because documentation, design and the schema each landed as its own unit — so the delivery
  shape, whether the schema travels as its own chained PR, is decided when publishing, by the
  human, not here. The schema also opens the `LM` SQLSTATE family, and `LM045` is the published
  `insufficient_stock` cause the API slices reuse for a warehouse that cannot cover a line (S8).
- **L14** (T2 delivered, and the decisions it took so they are not rediscovered). The wholesale
  amount is a **second, warehouse-only collection of the price vertical**, not a field of an
  existing one: `GET` and `PUT /api/catalog/wholesale-prices`, one amount per battery, replaced in
  place, with no delete path (the battery is the table's primary key and `LM003` refuses `DELETE`
  and `TRUNCATE`). It is deliberately **not** a field of `/api/catalog/prices`: that payload's key
  set is frozen by the web parsers, so a new key would either break them or ride along into a
  branch response, and S2 wants the isolation **structural** rather than a field someone can forget
  to strip — the wholesale table carries no location column, so a branch-scoped read cannot reach
  the amount at all. Why a sibling collection and not a path below `/api/catalog/prices/`: every
  path below that prefix is documented `404 not_found`, so a child of it would be a second contract
  living inside a refusal. Read shape: the matrix's own battery identity (`kind`,
  `catalog_entry_id`, `brand`, `model`, `capacity_ah`, `polarities`, `cells`) plus
  `wholesale_price` — an object holding `price`, `updated_at`, `updated_by_account_id` and
  `updated_by_display_name`, or JSON `null` when the warehouse has set none. The absence is `null`,
  never `"0.00"` and never an omitted key, because a battery without a wholesale price is not
  sellable wholesale (S4). Write shape: the request carries `price`, the response is exactly
  `{"catalog_entry_id","price"}`. The schema's refusals map to refusals this document already
  publishes: `LM001` (not a battery) and `LM002` (a retired battery) are `400 invalid_request`,
  because the client can act on neither and nothing is written, and `LM004` is the same
  `403 forbidden` the branch price matrix gives a non-warehouse account — the database's second
  line, not a new message. The **exclusion proof** is what T2 was for: once a wholesale amount
  exists, the counter catalogue, the quote catalogue and the branch price matrix payloads are
  byte-identical to the ones taken before it existed and carry neither the key nor the amount
  (`TestWholesalePriceHTTPExclusions`, `apps/api/internal/httpapi/wholesale_prices_test.go:512`).
  The evidence: RED was observed first — the route absent, `404 page not found` — then GREEN, then
  the whole `pricing` and `httpapi` packages and the full `make test-pg` green across 37 packages,
  and the parent re-ran its own check on top. Delivered as `04876fa`.
- **L15** (a routing change the parent decided, and its reason). T3 was named "businesses, balances
  and collections", but a collection is a payment against a wholesale sale and the sale is created
  by T4 — so collections moved to T4, which now owns the whole document together with its money.
  T3 keeps the registry and the balance (S6, S7, S17) and T4 gains S10; no Spec is rewritten, only
  the slice that implements it. The reason is ownership, not size: a collection writes the balance
  of a sale and is refused against that sale (S10), so a slice without the sale would have had to
  invent the very document it is paying against.
- **L16** (T3 delivered). A new `internal/wholesale` package and four routes under
  `/api/wholesale/businesses`: the list, which carries each business's balance read from the
  database, the create, the partial edit, and `POST /{id}/retirement`. There is **no delete route at
  all** — a `DELETE` is `405 method_not_allowed` on the collection and on the identity, and
  retirement is the only way a business leaves the active list. Retiring a business whose balance
  is not zero is refused with `400 outstanding_balance`, naming `business_id` and the canonical
  `balance` string a client can act on, and it is refused from the balance under the business row
  lock before the statement runs: `LM015` is the reachable code of this slice, while `LM011`-`LM014`
  are unreachable by design — no route, key or body writes `id`, `created_by_account_id` or
  `created_at`, and no method of this contract issues a `DELETE` or a `TRUNCATE` — and each of them
  is documented fail-closed with the answer the client would get. The contract is
  `apps/api/docs/wholesale-businesses.md`. Evidence: RED observed first, then the package and the
  whole `httpapi` suite green, then `make test-pg` green. Delivered as `7b9cb30`.
- **L17** (T6 delivered, and the money-presentation decision it raised). The third amount and the
  «Ventas por mayor» destination live in the unfolded row, exactly as L12 decided: the screen reads
  the branch price matrix and the wholesale page and joins them by `catalog_entry_id`, so one row
  carries the branch pair and the wholesale amount together; the write goes through the wholesale
  collection only when its box is ticked, and an unticked box writes nothing — unticking never
  deletes an amount. The legend and the button now count "destinos" rather than "sucursales",
  because the list holds a destination that is not a branch. **Money presentation, decided so nobody
  re-opens it:** on screen the product's existing presentation is kept — the catalogue's own
  formatter, `$ 1.234` (`formatCatalogMoney`, `apps/web/src/catalogPricesModel.ts:530-533`), so a
  branch's value stays byte-identical — and the canonical decimal string stays the wire and storage
  form (S16), while `Bs 1.234,56` remains the paper's presentation. Evidence: 11 component tests and
  51 model and transport tests RED first, then the full web suite (5,414), the typecheck, the lint
  and the build green; the parent re-ran its own check. Delivered as `789fa85`.
- **L18** (T4 delivered, and the decisions a reviewer must not rediscover). Five routes under
  `/api/wholesale/sales`: the list filtered by business, the issue, the detail, the collections and
  the cancellation. The issue body has **no price token at all** — no `unit_price`, no `price`, no
  `total` — and a body naming one is `400 invalid_request`, which is S3 tested as a rule and not as
  a convention. `not_priced` (`LM044`) and `insufficient_stock` (`LM045`) are published as **409**
  naming `variant_id`, because a line names a variant and not a catalogue battery; and
  `retired_business` is `400`, `sale_cancelled` is `409`, `sale_has_collections` is `409` — the
  S14/L7 v1 limit, refused the moment any money is registered — and `exceeds_balance` is `400`
  naming the sale. The isolation proof S12 asks for is executable rather than asserted:
  `TestSaleStoreIsolation` (`apps/api/internal/wholesale/sale_pg_test.go:596`) compares every other
  table and the metrics, cash-ledger, ledger and sellable reads byte for byte, before and after
  issuing a sale and registering a payment. A cancelled sale **keeps the money it was issued with**:
  its own `balance` still reads `total − collected` while the business's debt drops to zero, so any
  read must look at `status` first and must never treat that balance as collectable. One
  `make test-pg` run failed only on `internal/auth` under load and passed in isolation and on the
  retry; that is recorded as load-induced, not as a pass invented. Delivered as `3f44d21`.
- **L19** (T5 delivered, and where the paper deliberately leaves the board). The sheet lives in
  `internal/wholesale/sale_paper.go` and stands on `internal/paper` alone — no new geometry and no
  second palette. The route is `GET /api/wholesale/sales/{id}/sale.pdf`, and the file name
  `venta-mayorista-VM-1-000001.pdf` is derived from the series and from nothing else (S9). A
  cancelled sale prints as cancelled with its motive, and a renderer that cannot draw the document
  answers `503`, because the paper is the whole document or nothing (S15). It was inspected
  rendered, not only asserted: a three-line sale, a cancelled one, and a 100-line sale that takes
  four pages. Three deliberate deviations from the board, with their reasons: the field is labelled
  **`Documento`** and not `NIT`, because the registry stores a free-text document and this vertical
  never asks for a tax id; the row reads **`Cobrado`** and not `Cobrado ahora`, because the
  persisted `collected` includes the later payments and a paper saying "ahora" would go stale the
  moment one arrives; and the third facts box is **`Estado`** (`Vigente`/`Cancelada`), because this
  document states no single payment method — the money may arrive in several — so a "Forma de
  pago" box would be a fiction. Delivered as `1168cee`.
- **L20** (T7 delivered). The desk is four steps — the business, the lines, how much is collected
  now, the issue — and its body carries exactly
  `{business_id, collected_at_issue, lines[{variant_id, quantity}]}`: no price, no total and no
  actor. The unit amounts are read **read-only** from the wholesale price collection joined with the
  warehouse stock, so the screen shows what the server would charge and never sends it back. A draft
  survives `not_priced` and `insufficient_stock`: the refusal says nothing was issued and leaves the
  business, the lines and the amount collected so far exactly as the operator typed them, because
  those two refusals are about the catalogue or the stock and not about the draft.
  Delivered as `3e61164`.
- **L21** (T8 delivered in two commits: `091305d` the registry, `18cf2ad` the history, the
  collections and the cancellation). The registry's balance is **the API's**: it is re-read after
  every write — create, edit, retirement and collection — and never patched in the browser, so the
  number on screen is always the one the server has just computed. The history reads
  `GET /api/wholesale/sales?business_id=…`, newest first, and shows a cancelled sale with its motive
  while **never** offering it a collection: the wire's own `balance` for a cancelled sale still
  reads `total − collected` (L18), so the screen derives what is owed as zero from `status` and
  never trusts that field for a decision. The cancellation action is always rendered for a live sale
  and states `sale_has_collections` in the product's words when it fires, instead of hiding itself:
  a limit the operator cannot see is a limit they will rediscover by pressing the button that is not
  there. Four things from the board were deliberately **not** reproduced, with their reasons: its
  three-figure band, because no aggregate route exists and this screen will not invent one by
  summing pages; its sticky rail, because a collection must name one sale, so the form lives inside
  that sale's history row; its date field, because the moment is the database's clock and the body
  carries no date (S10); and its keyboard shortcuts, because those belong to a later pass and T8 is
  the record, the history and the money. Evidence: 20 new tests RED first, then the whole web suite
  (5,456), the typecheck, the lint and the build green; the parent re-ran its own check. T9 is with
  an independent verifier right now and stays unticked here until that report lands.
- **L22** (independent verification, its outcome, and the two corrections it makes to earlier
  entries). T9's verifier ran **read-only against a real stack at HEAD `e7b8b3e`** and returned
  **pass with findings**, with **S1-S17 all satisfied**, each by its own observation and not by a
  test name: the sale writes no `sales`, `sale_lines` or `sale_units` row (S1); a branch is locked
  out of every branch-shaped payload and answered the same `403 forbidden` (S2, S17); the frozen
  price survives a catalogue change in the detail **and** in the printed paper (S3); the stock moves
  only at location `1`, `reserved` is never written, and a refused oversell leaves header, lines,
  collections and balances byte-identical (S8); the cents arithmetic of a multi-line sale and the
  one-cent collection boundary are exact (S10, S16); fifteen table families plus the metrics,
  cash-ledger and ledger reads are identical before and after a sale and a collection (S12); the
  cancellation returns every balance and clears the debt (S14); and the **31 pre-existing requests
  of other verticals** answer byte-identically under the production composition, which is the shared
  surfaces risk the slice boundary was there for (S12, S17). Three advisories were raised. First,
  **the cancelled paper's balance — a real defect, being fixed now**: the sheet prints
  `Saldo a cuenta` as `total − collected` for a cancelled sale, and that number is no longer owed
  (S14, L18). The fix, as decided: a cancelled sale prints `Saldo a cuenta` as `0,00` beside its
  cancellation note, while its `Total` and `Cobrado` stay exactly as issued, so nothing is
  rewritten and a debt that has already left the business is never printed as collectable. Second,
  **the second-cancellation wording**: L18's sentence "`sale_cancelled` is `409`" reads as if a
  second cancellation answered `sale_cancelled`. The code is right and L18 is imprecise:
  `sale_cancelled` is a **payment** against a cancelled sale (`LM051`), while a **second
  cancellation** is `409 conflict` (`LM030`). L18 is left exactly as it was written and this entry
  is the authority for it. Third, **the administration list is not the sellable catalogue**: L14's
  list publishes every active battery and reports an unpriced one as `wholesale_price: null`,
  because that surface exists to set the amount; S4's "does not appear in the wholesale catalogue"
  speaks of the **sellable** catalogue a sale is built from, where a battery without an amount is
  absent and naming it is `not_priced` (`LM044`). Two lists, two purposes — L14 administers, S4
  sells — and neither contradicts the other. Still **unverified**, and not claimed: the Playwright
  end-to-end proof of the catalogue screen, which needs a full stack and browsers, and the paper's
  `503` path, which is code-read and unit-tested only and was never observed. T9 is **not** ticked
  here: it closes once the paper fix above is verified.
- **L23** (the intermittent `internal/wholesale` database-test failure, and its two-sided fix). A
  future reader must not re-diagnose this. **Symptom and rate:** the package's database tests failed
  2 of 25 runs, batch-clustered, always as `test PostgreSQL admin connection failed` in 0.02-0.03 s,
  while other tests of the same package connected fine in the same run. It is neither order- nor
  concurrency-dependent: each test alone and the four together were green, the package holds no
  `t.Parallel()`, and after a full run `max_connections=100` with zero databases and zero sessions
  left behind. **Cause, measured:** `scripts/test-pg-fixture.sh` judged readiness with `pg_isready`
  over the container's unix socket, and the postgres image answers that from a **temporary
  socket-only server** it runs for its init scripts before the real postmaster binds 5432. When the
  health check landed in that window the manifest was published with the port closed, the
  postmaster appeared 0.7-1.1 s later, and a test connecting inside it got
  `dial tcp <ip>:5432: connect: connection refused` — a refused dial that never reached
  PostgreSQL, which is why the fixture log held no connection error at all. `testpg.Open` connected
  once and discarded that error with `t.Fatal(...)`. **Fix, two sides:** the package now waits for
  the admitted address to answer the PostgreSQL handshake before `testpg.Open` (15 s bound, pin
  tests that fail if the wait is removed, mutation-proven, inert without a manifest); and the
  shared cause was fixed upstream — the fixture's health command now probes `127.0.0.1:5432`,
  which only the real postmaster answers, and `testpg.Open` includes the error it used to throw
  away. **Evidence, including what was NOT proven:** ten green runs of the package; the same instant
  answering `/var/run/postgresql:5432 - accepting connections` (exit 0) while `127.0.0.1:5432`
  answered `no response` (exit 2), observed three times; and in forty start cycles under the new
  probe the manifest always landed after the postmaster logged `listening`, by +1.0 s to +2.0 s.
  **The losing race itself was never reproduced in forty cycles on this host:** the fix rests on
  the proven mechanism and on the observed verdict divergence, not on an observed bad run, and it
  is recorded that way on purpose. **Residual risk:** a very cold host spends more of the fixture's
  30 health retries in the socket-only phase, and an image that stopped binding TCP on start would
  make `up` wait for its timeout instead of failing fast.
- **L24** (the closing state of the vertical). The verifier's **ten probes** now live in
  `apps/api/internal/httpapi/wholesale_verifier_pg_test.go` as this package's own tests, each naming
  the Spec it proves, with **no assertion weakened and no case dropped**; the only functional
  adaptation is that the evidence PDF goes to a temporary directory instead of an absolute path
  outside the repository. They prove what nothing else in the package did, because they mount every
  vertical the document touches and drive the real router: **S1 end to end** — no branch sale is
  written while the wholesale document is issued — **S12 with real branch activity present**, every
  branch money table, closing table, metric, cash ledger and ledger payload byte-identical across a
  sale plus a collection, the **collection ladder to the cent**, and the **consecutive series**. The
  overlap with the existing per-vertical tests is known and was kept on purpose: a duplicated
  assertion costs about a second of suite time and does nothing harmful, while the full-router
  sweep is the only proof that the vertical leaves the rest of the system alone. The branch is now
  **22 commits, 70 files, 23,416 insertions and 111 deletions against `master` at `a0c5e87`**, and
  **the delivery shape is the human's decision and is not taken here**: push, pull request and merge
  are his, and the ~400-line review slice was exceeded long ago (L13), so the shape has to be chosen
  when publishing. What remains **unverified**, plainly and without softening: the Playwright
  end-to-end proof of the catalogue price screen was **never written** — it needs a full stack and
  browsers — and stays a Follow-up; the paper's `503` render path is proven at the unit level and by
  code reading, **not end to end**; and the fixture race behind the intermittent failures was
  **never reproduced on this host**, so its fix rests on the mechanism and the observed verdict
  divergence recorded in L23 and on nothing more.
- **L25** (verbatim, the human removing a legend he had accepted; and what it decides). «en la venta
  el papel que generamos, hay que eliminar ese recuadro que dice sin garantia, no es necesario
  mostrar esto!» He is **removing a requirement, not adding one**: the stamp box that carried
  `Venta sin garantía y sin números de serie: solo cantidades.` disappears whole — its frame, its
  `Sin garantía` title and its two lines — and S15 is rewritten to state the absence instead of the
  copy. Before complying, the parent put the consequence in front of him: the paper is the **only**
  thing that states the mercadería goes without warranty, so a business that receives it has nothing
  written to contradict a later warranty claim; and the box's second line — that the goods leave the
  warehouse's stock and not a branch's, and that the sale enters no branch's cash or metrics — was
  internal information that should not travel to a customer in the first place. He chose to remove
  it knowing both. Nothing else on the sheet changes: the business's data, the lines, the totals,
  the series, the issuer and the **separate stamp band** stating that the document is not a fiscal
  invoice or a sales receipt all stay exactly as they are, because that band is the fiscal statement
  and not the warranty copy. The removal lands under T5, which reopens for it and closes with the
  commit that takes the box out.
- **L26** (the two changes the human asked for after using the demo; and T5 closing). Both came from
  using the thing rather than from reading it. **The screen:** the desk kept the sold lines and the
  cobro panel on screen after a sale — guarded, but visible — so a finished document read like
  merchandise still waiting to be sold. It now **consumes the draft on issue**: the sold lines and
  the cobro panel leave the screen, only the emitted summary and its paper remain, and a new sale
  brings the empty desk back. The guard that makes a second issue impossible is **untouched** and
  stays pinned by its own test, so this fix weakens nothing. **The paper:** the «sin garantía» box he
  asked to remove, in his own words (L25), is gone, and the sheet carries no warranty wording at
  all — the absence is pinned on an **issued** and on a **cancelled** sheet, so the removed copy
  cannot come back on either of them. The closing block and the signatures keep their spacing
  because the reserve now measures **only what is drawn**, so taking the box out leaves no gap where
  it stood. The rendered artefacts were checked by the parent and not assumed: the old render
  carried the two lines, and the new live and cancelled renders carry neither. One parent mistake
  belongs here, because it is exactly what makes somebody distrust a fix that is in fact correct:
  the first attempt looked failed because the demo's **original process was still serving the port**,
  so the paper generated after a botched restart came from the old binary — the fix had been right
  from the first build. **The branch is complete: every task T1-T9 is closed.** Delivery — push,
  pull request and merge — is the human's decision, and he has now given it for this branch.
