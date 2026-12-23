# Wholesale sale (Venta mayorista)

The wholesale sale is the **warehouse's own document**: it sells batteries from the warehouse
(location `1`) to a **business of the registry**, at the amount the **wholesale price** holds
for that battery, and it keeps a **current account** per business. It is never a branch sale:
it does not live in `sales`, `sale_lines` or `sale_units`, it carries no `branch_sequence` and
no `warranty_number`, it has no route under `/api/sales`, and it never appears in any branch's
history. `admit_sale()` already refuses a sale from location `1` (SQLSTATE `LV001`), so a
wholesale sale **cannot** be a `sales` row without breaking a rule that is already proven.

It is a document of paper and quantities: **no warranty and no serial numbers** — no unit
table, no serial column, no warranty term, no warranty number and no certificate route. A line
carries a **quantity** of one battery, never one record per piece.

## The price is the catalogue's and the sale has none

**The sale has no price field.** The request states a business, what was collected on the spot
and, per line, a battery and a quantity. Naming `unit_price`, `price`, `min_price`,
`suggested_price`, `subtotal` or `total` — at the top of the body or inside a line — is
`400 invalid_request`, and a JSON number where an amount belongs is the same refusal. There is
no way to write a sale's price by hand.

The amount of every line is the **warehouse's wholesale price** of the battery
(`/api/catalog/wholesale-prices`, `docs/wholesale-prices.md`), **copied into the line when the
sale is issued and frozen there**: a later catalogue change never rewrites an issued sale.
A battery **without** a wholesale price is not sellable wholesale — it is refused with
`409 not_priced`, never sold at zero nor at a branch's price. What is sold wholesale is what is
a `catalog_entries` row of `kind = 'battery'` and an active one: a product of the other kind, a
retired battery or an unknown variant is `400 invalid_request`.

Money is a **canonical decimal string** end to end (`"96000.00"`), stored in `numeric(12,2)`,
multiplied in **integer cents** in Go and never in floating point. On the document the
arithmetic is exact to the cent: `subtotal = unit_price × quantity` and `total` is the sum of
its lines.

## The warehouse's own series

A wholesale sale has **its own numbering**, distinct from a sale's `<branch>-<six digits>` and
from a quote's `PF-<origin>-<six digits>`:

```
VM-<location>-<six digits>          VM-1-000001, VM-1-000002, …
```

The number is **allocated by the database** under the location row lock, from this document's
own history — the client never chooses it and never influences it. The paper's file name is
derived from it: `venta-mayorista-VM-1-000001.pdf`.

## The stock that falls is the warehouse's

Selling decrements `inventory_balances.existing` of **location `1`** and of no other location,
per sold variant, under the balance row lock and inside the document's own transaction, with
the guards a branch sale already applies: never below zero, never below `reserved`, and
`reserved` is never written.

Selling more than the warehouse holds is `409 insufficient_stock` — the cause the schema raises
as `LM045` and the product already publishes for a branch sale. **A refused sale writes nothing
at all**: no header, no line, no stock movement, because the whole document is one transaction.

## Collections and debt

The sale is created with the amount collected on the spot — `collected_at_issue`, which may be
`"0.00"` — and the rest becomes that business's debt:

```
balance = total − collected          collected = collected_at_issue + Σ payments
a business's balance = Σ balance of its non-cancelled sales
```

A later collection is registered against **one named sale**, so the sale, its paper and the
business agree and nobody has to invent an allocation across documents:

* the **amount** must be greater than zero and may not exceed the **outstanding balance of the
  sale it names** (`400 exceeds_balance`, which states the balance that is left);
* the **method** is one payment of the product's own vocabulary — `cash` or `transfer`.
  There is **no `card`** and **no `mixed`**, because a collection is one payment;
* the **moment** is the database's clock and the **account** is the session's; neither is part
  of the body;
* the row is **written once** and never rewritten nor removed.

There is **no credit limit, no due date, no late fee, no ageing and no refusal for owing**:
a business can always be sold to, and its account is only ever the balance. A sale is refused
only for a missing wholesale price or for the warehouse's stock.

**The wholesale money is apart.** Neither the sale nor its collections enter a branch's cash, a
branch's closing, a branch's metrics, the ledger or the till expectation of any branch: no
`branch_cash_movements`, no `branch_fund_movements`, no `branch_closings` and no `closing_*`
row is written, no branch sale, return or warranty is created, and every branch-facing read —
its metrics, the consolidated metric, its cash ledger, the warehouse's ledger and its counter
catalogue — stays byte-identical before and after the whole document.

## Cancellation

A sale is cancelled **with a motive** of `1..200` characters after trimming — the bound a quote
is voided with — and the cancellation is the only transition the document has:

* the **quantity returns** to the warehouse's `inventory_balances.existing` in the same
  transaction, without touching `reserved`;
* the sale **leaves the business's account**, so its debt is zero: `business_balances` sums
  only its live sales, while the cancelled document keeps the money it was issued with —
  `total`, `collected` and its lines are never rewritten;
* the document **does not disappear**: it keeps its number, its lines and its paper, stays in
  the history and in its detail, and states its `status`, its `cancelled_at` and its motive;
* it is cancelled **once**; a second cancellation is `409 conflict`.

### The v1 limit: a sale with collections is not cancelled

A wholesale sale that **already has collections registered** is `409 sale_has_collections`, and
the state is left exactly as it was. Giving that money back would need a **till**, and this
vertical has none and touches no branch's; a refund, a partial return or a credit note is a
future vertical, not an exception to this one (recorded as a Follow-up of the vertical's
document). A sale with a payment is therefore **not** cancellable in v1, and that is a rule of
the contract, not an accident of the implementation.

## Authority

Every route requires the **warehouse administrator**: account `1` assigned to location `1` with
a completed password change — the same predicate `/api/catalog/prices`,
`/api/catalog/wholesale-prices`, `/api/suppliers` and `/api/wholesale/businesses` already
apply, and the store verifies the `auth_accounts` binding (`id` plus `location_id`) again
before touching any row.

* A branch administrator, a clerk, any other account, or the warehouse account with a pending
  password change is refused **exactly the refusal those surfaces give it**:
  `403 {"error":"forbidden"}` — never a new guard, a role or a flag.
* An unauthenticated caller is refused `401 {"error":"unauthenticated"}`.
* Authority is decided **before** the method, the framing and the body.
* A mutation also needs the ordinary same-origin `Origin`/`Sec-Fetch-Site` check and the
  `X-CSRF-Token` header derived from the session. A write carrying a query string is
  `400 invalid_request`.
* Authority always comes from the session: the body carries **no** account, location, number,
  status, price or date, and naming one is `400 invalid_request`.

## Routes

| Method | Path | Success | Meaning |
| --- | --- | --- | --- |
| `GET` | `/api/wholesale/sales?business_id=&page=&page_size=` | `200` page | The warehouse's history, newest first |
| `POST` | `/api/wholesale/sales` | `201` detail | Issue a sale |
| `GET` | `/api/wholesale/sales/{id}` | `200` detail | One document with its business, its lines and its payments |
| `POST` | `/api/wholesale/sales/{id}/collections` | `201` payment | Register one payment against that sale |
| `POST` | `/api/wholesale/sales/{id}/cancellation` | `200` detail | Cancel that sale with its motive |
| `GET` | `/api/wholesale/sales/{id}/sale.pdf` | `200` PDF | The Carta sheet of that sale, as a download |

No other method is served on a route (`405 method_not_allowed`, `Allow` names the ones it
does). `/api/wholesale` is this vertical's own prefix: the business book owns
`/api/wholesale/businesses` and this document owns `/api/wholesale/sales`. An unknown path
below the collection is `404 not_found` as JSON, and an ambiguous path is refused before it can
be cleaned or redirected — a doubled slash, a `.` or `..` segment, a backslash, a NUL or an
encoded alias (`%73ales`) is `404 not_found`.

## Issue

```
POST /api/wholesale/sales
```

```json
{"business_id":1,"collected_at_issue":"1000.00",
 "lines":[{"variant_id":18,"quantity":5},{"variant_id":19,"quantity":2}]}
```

| Field | Meaning |
| --- | --- |
| `business_id` | **Mandatory.** The id of a **registered, active business** (`/api/wholesale/businesses`). A free-text recipient is not part of this contract |
| `collected_at_issue` | **Mandatory.** Canonical money, `"0.00"` admitted: what the business paid on the spot. It may not exceed the total |
| `lines` | **Mandatory.** `1..100` lines, each a `variant_id` (`1..2147483647`) and a `quantity` (`1..1000000`) of one variant, each variant at most once |

The document is **token-exact**: only these three keys and, inside a line, only `variant_id`
and `quantity`; each key once (duplicates include escaped-equivalent spellings), a JSON number
where an amount belongs is refused, no nested object where a value belongs, no trailing input,
and a body above 6 KiB is rejected. A JSON number where an amount belongs is never money.

A business that **left the registry** is refused by its identity, in the same shape the branch
price list gives a retired branch:

```json
{"error":"retired_business","business_id":3}
```

An **unknown** business is `400 invalid_request`. The answer is `201` with the whole document,
whose `number` the database allocated and whose origin is the session's account.

## Read: the history

```
GET /api/wholesale/sales?business_id=&page=&page_size=
```

| Parameter | Meaning |
| --- | --- |
| `business_id` | Optional: one business of the registry (`≥ 1`). A stated `0` is not a filter |
| `page` | A canonical integer from 1 to 1000000, default 1 |
| `page_size` | One of `10`, `25` or `50`, default 10 |

The query is token-exact: repeated parameters, unknown keys, empty values, a bare `?` and
non-canonical integers (`01`, `+1`, `1e3`, `1.0`, `%31`) are `400 invalid_request`.

```json
{"sales":[
  {"id":2,"number":"VM-1-000002","business_id":1,"business_name":"Distribuidora Norte",
   "status":"issued","total":"96000.00","collected":"0.00","balance":"96000.00",
   "issued_at":"2026-11-04T10:00:00Z","cancelled_at":null,"cancellation_motive":""},
  {"id":1,"number":"VM-1-000001","business_id":1,"business_name":"Distribuidora Norte",
   "status":"cancelled","total":"5000.00","collected":"0.00","balance":"5000.00",
   "issued_at":"2026-11-03T09:00:00Z","cancelled_at":"2026-11-03T12:00:00Z",
   "cancellation_motive":"error de carga"}],
 "page":1,"page_size":10,"total":2}
```

The rows are **newest first** by issue and identity, `total` counts every document the filter
answers (`sales` is the whole filtered set, not the page), and a **cancelled sale stays in the
history** with its motive.

## Read: one document

```
GET /api/wholesale/sales/{id}
```

```json
{"id":1,"number":"VM-1-000001",
 "business":{"id":1,"name":"Distribuidora Norte","phone":"555-1234",
  "document":"J-12345678-9","address":"Av. Principal 100","retired":false,
  "retired_at":null,"balance":"96000.00"},
 "status":"issued",
 "total":"96000.00","collected_at_issue":"0.00","collected":"0.00","balance":"96000.00",
 "issued_at":"2026-11-04T10:00:00Z","issued_by":{"account_id":1,"display_name":"Almacén"},
 "cancelled_at":null,"cancellation_motive":"",
 "lines":[{"variant_id":17,"catalog_entry_id":9,"brand":"TOYO","model":"90D31",
  "capacity_ah":"35","polarity":"L","quantity":2,"unit_price":"96000.00",
  "subtotal":"192000.00"}],
 "collections":[]}
```

| Field | Meaning |
| --- | --- |
| `business` | The **record of the registry** it names, with that business's own `balance` — the sum of its live sales, not this document's |
| `status` | `issued` or `cancelled`; the only two states |
| `total` | The money of its lines, frozen |
| `collected_at_issue` | What was paid on the spot when it was issued |
| `collected` | `collected_at_issue` plus every payment registered against it |
| `balance` | `total − collected`: what this document still owes. A **cancelled** sale keeps the money it was issued with, and its debt leaves the business's account |
| `issued_at` / `issued_by` | The database's moment and the account that issued it, with the display name that account carries (possibly empty) |
| `cancelled_at` / `cancellation_motive` | The cancellation fact: both present, or a `null` and the empty text |
| `lines` | The batteries sold by the piece, with the frozen `unit_price` and its `subtotal` |
| `collections` | The payments of this document, oldest first |

An unknown identity is `404 not_found`. A line states no serial and no warranty: a document
of the paper carries quantities.

## Collect

```
POST /api/wholesale/sales/{id}/collections
```

```json
{"amount":"4000.00","method":"cash"}
```

| Field | Meaning |
| --- | --- |
| `amount` | **Mandatory.** Canonical money, greater than zero, never above the outstanding balance of this sale |
| `method` | **Mandatory.** `cash` or `transfer`. `card` and `mixed` are not collections |

The body carries nothing else: the moment is the database's clock, the account is the
session's, and the sale is the path. The answer is `201` with the payment this
document just wrote:

```json
{"id":1,"sale_id":1,"amount":"4000.00","method":"cash",
 "collected_at":"2026-11-04T11:00:00Z","registered_by_account_id":1}
```

A payment above the balance is refused with the balance that is left, in the shape the book
already uses for a debt:

```json
{"error":"exceeds_balance","sale_id":1,"balance":"6000.00"}
```

A payment against a **cancelled** sale is `409 sale_cancelled`, because that document left the
business's books:

```json
{"error":"sale_cancelled","sale_id":1}
```

## Cancel

```
POST /api/wholesale/sales/{id}/cancellation
```

```json
{"motive":"error de carga"}
```

| Field | Meaning |
| --- | --- |
| `motive` | **Mandatory.** `1..200` characters after trimming; stored trimmed |

The answer is `200` with the whole document (`"status":"cancelled"`, its `cancelled_at` and its
`cancellation_motive`). A **second** cancellation is `409 conflict`; an unknown document is
`404 not_found`; and a sale that **already has collections** is refused, which is the v1 limit:

```json
{"error":"sale_has_collections","sale_id":1}
```

## The paper

`GET /api/wholesale/sales/{id}/sale.pdf`

The rendered Carta of `internal/wholesale` (`RenderSalePaper`), served with:

| header | value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="venta-mayorista-VM-1-000001.pdf"` |
| `Content-Length` | the exact length of the bytes |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |

The file name is the sale's own number of the warehouse's series, ASCII only
(`venta-mayorista-<number>.pdf`), so two documents never share a file and a client saves the
paper it is looking at. It is built on the shared vocabulary of `internal/paper` — the same
Carta page, 72 pt margin, logo, palette, heading band, alternating rows and closing block as
the quote, the dispatch act, the warranty and the loan receipt — and adds no page, no colour
and no geometry of its own.

The sheet carries:

* the **issuer**, which is the warehouse the sale belongs to (`locations.name` of the sale's own
  location, read in the same snapshot as the document) and the account that registered it, as
  `Usuario: <nombre>` — the line the certificate prints, omitted when the account names nobody;
* the sale's **number** of its own series and the moment it was **issued**;
* the **business of the registry** with its record: name, document, phone and address (a field
  the record does not state is drawn as nothing at all, never as a zero);
* the **line detail**: the quantity of each battery, its frozen unit price and its subtotal;
* the **total**, what was **collected** and the **outstanding balance** — `balance = total −
  collected` — with the note that the balance has no due date;
* the stamp band of every page, with the legend the product pins literally:
  `Este documento no es una factura fiscal ni un comprobante de venta.`

A line is a **quantity** and never one record per piece: the paper carries no serial number, no
warranty term and no unit table (S13).

The sheet says **nothing about a warranty**. The stamped box that stated `Sin garantía` and
`Venta sin garantía y sin números de serie: solo cantidades.` was **removed** from the paper
at the product's request («en la venta el papel que generamos, hay que eliminar ese recuadro que
dice sin garantia, no es necesario mostrar esto!»). Its second line was **internal information**
— that a wholesale sale touches no branch's cash and no branch's metrics (S12) — and a fact of
the system is not a statement to hand a business on paper: the rule it described still holds and
is still proven, it is simply no longer printed. Neither an issued nor a cancelled sheet draws
`Sin garantía`, `sin garantía` or `números de serie`, and the tests pin that absence
literally on both, so no later change brings the wording back silently. Nothing else of the
closing part moved: the figures, the two notes and the two signature lines keep the spacing of
the shared paper, so the removed box leaves no gap behind.

A **cancelled** sale keeps its paper and the sheet states
the cancellation, its moment and its motive in its own block — with the line
`El saldo pendiente quedó anulado con la cancelación.` — and repeats the state in the footer of
every page, so a cancelled paper is never read as a live sale (S14). The cancellation leaves
that sale's pending debt at zero, so the closing block of a cancelled sheet prints
`Saldo a cuenta Bs 0,00`: **the paper never states a debt the system no longer holds**. The
total and what was collected keep their real values, because the money that was collected is
never hidden and such a sale cannot be cancelled anyway.

Money is printed the way the product prints money on paper — `Bs 1.234,56` — computed on integer
cents, so no binary float ever touches a figure. The figures are the document's own: the lines
add up to the total, and a stored value that does not is a document the renderer refuses.

A renderer that refuses the document is `503 service_unavailable`: the paper is either the whole
document or nothing, so no half sheet and no empty `200` are served. An unknown document is
`404 not_found`, an ambiguous or non-canonical identity is `400 invalid_request`, a branch
account is `403 forbidden` and a route that carries no query string refuses one that does.

## Money

| Rule | Statement |
| --- | --- |
| Canonical text | `"96000.00"`, exactly two decimals, no padding, no exponent, no comma |
| Storage | `numeric(12,2)` like the rest of the schema; the whole range is `1..9999999999.99` |
| Arithmetic | Integer cents in Go; the sums of the document are the database's own views |
| JSON | An amount is **always a string**. A JSON number where money belongs is `400 invalid_request` |
| The zero | `"0.00"` is an amount here — a settled account is a state — and never the absence of one |

## Failures

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | A key outside the contract — including any price token —, a wrong type, a duplicate key, a missing or empty field, a body above the limit, a bad query, a query string on a write, a non-canonical identity or amount, an unknown business, a line that is not a battery, `collected_at_issue` above the total |
| 400 | `retired_business` | The business of the sale left the registry; the payload names `business_id` |
| 400 | `exceeds_balance` | A payment above the outstanding balance of its sale; the payload names `sale_id` and `balance` |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The caller is not the warehouse administrator, or the mutation guard failed |
| 404 | `not_found` | An unknown document, an unknown path below the collection, or an ambiguous or aliased path |
| 405 | `method_not_allowed` | Any method a route does not serve (`Allow` names the ones it does) |
| 409 | `not_priced` | The battery has no wholesale price: it is not sellable wholesale. The payload names `variant_id` |
| 409 | `insufficient_stock` | The warehouse cannot cover the line. The payload names `variant_id` |
| 409 | `sale_cancelled` | A payment against a cancelled sale. The payload names `sale_id` |
| 409 | `sale_has_collections` | The cancellation of a sale that already has payments — the v1 limit. The payload names `sale_id` |
| 409 | `conflict` | A cancellation taken twice |
| 503 | `service_unavailable` | Pool, database, the renderer of the paper, or any unmapped failure |

Failures never leak driver, SQL, or configuration details; only the database's own rejection is
trusted. A refused request writes nothing, which the tests assert by comparing the document's
tables and the warehouse's stock before and after.

## The code map

Migration `089` declares this vertical's `LM` SQLSTATE family. Every code it can raise on this
document's tables is published here as one wire cause, reusing the product's existing
vocabulary rather than inventing a parallel one:

| SQLSTATE | Database rule | Wire answer |
| --- | --- | --- |
| `LM020` | A wholesale sale is born issued and uncancelled | **Not reachable**: `POST /api/wholesale/sales` has no `status`, `cancelled_at` or `cancellation_motive`. Fail-closed answer: `400 invalid_request` |
| `LM021` | A wholesale sale requires an active warehouse location | `503 service_unavailable`: the installation lost the location this document belongs to |
| `LM022` | A wholesale sale is issued only by the account of the warehouse | `403 forbidden`: the database's second line for the authority the session already holds |
| `LM023` | A wholesale sale names a registered business | **Not reachable**: the store reads the business row before the header. Answer: `400 invalid_request` |
| `LM024` | A wholesale sale names an active business | `400 retired_business` naming `business_id` |
| `LM025` | The warehouse's series is exhausted | `409 conflict`: the warehouse cannot issue another document of this series |
| `LM026` | A wholesale sale carries at least one line | **Not reachable**: `lines` is mandatory and non-empty. Fail-closed answer: `400 invalid_request` |
| `LM027` | The total of a sale is the money of its lines | **Not reachable**: the total is computed from the frozen prices in the same transaction. Fail-closed answer: `400 invalid_request` |
| `LM028` | The money leaves `numeric(12,2)` | `400 invalid_request`: checked in integer cents before anything is written |
| `LM029` | An issued sale keeps its number, its business and its money | **Not reachable**: the only update writes `status` and `cancellation_motive`. Fail-closed answer: `400 invalid_request` |
| `LM030` | A wholesale sale is cancelled once | `409 conflict` |
| `LM031` | The only transition is issued → cancelled | **Not reachable**: the store only ever writes `cancelled`. Fail-closed answer: `400 invalid_request` |
| `LM032` | A cancellation states its motive | `400 invalid_request`: the store canonicalizes the motive first |
| `LM033` | A sale with collections is never cancelled | `409 sale_has_collections` naming `sale_id` |
| `LM034` | Cancelling requires an existing balance row | `503 service_unavailable`: an invariant of the installation, not a client's decision |
| `LM035` | A wholesale sale is never deleted | **Not reachable**: there is no delete route and no method of this contract issues a `DELETE` |
| `LM040` | A line belongs to a persisted sale | **Not reachable**: the header is written first in the same transaction. Fail-closed answer: `400 invalid_request` |
| `LM041` | A cancelled sale receives no line | **Not reachable**: a line is only ever written at issue. Fail-closed answer: `400 invalid_request` |
| `LM042` | A line states no price of its own | **Not reachable**: this contract has no price field, so the line is always written without one. Fail-closed answer: `400 invalid_request` |
| `LM043` | A line names an active battery | `400 invalid_request`: not a battery, or a retired one |
| `LM044` | The battery has no wholesale price | `409 not_priced` naming `variant_id` |
| `LM045` | The warehouse cannot cover the sale | `409 insufficient_stock` naming `variant_id` |
| `LM046` | A line is frozen once issued | **Not reachable**: no route writes or deletes a line |
| `LM050` | A collection requires a persisted sale | **Not reachable**: the sale is read and locked first. Fail-closed answer: `400 invalid_request` |
| `LM051` | A cancelled sale takes no collection | `409 sale_cancelled` naming `sale_id` |
| `LM052` | A collection cannot exceed the balance of its sale | Answered from `wholesale_sale_balances` under the sale's own row lock before the statement, as `400 exceeds_balance` with the balance. A guard that fires anyway is `409 conflict` |
| `LM053` | A collection is written once | **Not reachable**: no route updates or deletes a payment |
| `23503`, `23514`, `22001`, `22003`, `22P02` | A missing reference, a column check, a bounded text, a value out of range, a value the type refuses | `400 invalid_request` |

The rules that cannot be reached through this contract stay the database's own: they are not
removed, they are simply not offered a door, and a later surface that opens one must map them
here first. `LM011`–`LM015` (the business registry) belong to the book's own document.

## Database invariants

This contract owns three tables and reads two views of migration `089`:

| Object | Shape |
| --- | --- |
| `wholesale_sales` | `id`, `location_id` (always `1`), `location_sequence`, `number` (`VM-<location>-<six digits>`), `business_id`, `total`, `collected_at_issue`, `issued_by_account_id`, `issued_at`, `status`, `cancelled_at`, `cancellation_motive` |
| `wholesale_sale_lines` | `sale_id`, `variant_id`, `quantity`, `unit_price`, `subtotal` — one row per battery of the document, frozen |
| `wholesale_collections` | `id`, `sale_id`, `amount`, `method`, `collected_at`, `registered_by_account_id` — append-only |
| `wholesale_sale_balances` | The document's own money: `total`, `collected` and `balance`, derived once by the view |
| `business_balances` | A business's debt: the sum of `balance` over its **non-cancelled** sales |

`admit_wholesale_sale()` allocates the series under the location lock and pins the location, the
issuing account and the business; `apply_wholesale_sale_line()` copies the wholesale amount,
derives the subtotal and decrements the warehouse's stock; `require_wholesale_sale_total()`
compares the document with its lines at commit; `admit_wholesale_collection()` serialises the
payments of one sale under its header lock and refuses more than the balance;
`cancel_wholesale_sale()` states the motive once, returns the quantity and refuses a sale with
payments. Nothing here is deleted: `DELETE` and `TRUNCATE` are refused on all three tables.

## Realtime

This domain adds no realtime scope and no notification code of its own. The stock movement of a
line is applied through `inventory_balances`, so the `inventory` scope the rest of the product
already invalidates is invalidated inside the same transaction; the document and its account
are re-read on navigation.

## Wiring

The sale mounts on the composed API, after the business book it names:

```go
wholesaleStore := wholesale.New(pool)
api, err = httpapi.NewWithBusinesses(api, service, cfg, wholesaleStore)
api, err = httpapi.NewWithWholesaleSales(api, service, cfg, wholesaleStore)
```

`NewWithWholesaleSales` owns only `/api/wholesale/sales` and its two action paths; every other
request is forwarded to the composed handler unchanged, with the usual `Cache-Control: no-store`
and `X-Content-Type-Options: nosniff` headers. Without the store the routes stay unregistered
(`404`), exactly like the other collections on the legacy factories.
