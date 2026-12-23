# Métricas de la sucursal (Metrics)

The branch's own metrics screen, cut **by settlement period and never by calendar
month**: the money of the period, the operational drawer, the purchase envelope,
the best-selling batteries by units, the scrap and the current state.

The read is a **projection, not a second calculation**. Everything a settlement
already states — the money the period collected, the drawer, the envelope and the
material sheet — is read from the closing document itself, through the same
derivation the branch already sees in its workspace, so the metrics and the acta of
one settlement can never disagree. The only numbers this read adds are the ones no
document holds: how many sales and units the window produced, which models they
were, and how many units the shelf has today.

## Authorization

The identity must be a completed **branch** session: an account with `id > 1`
assigned to an active location with `id > 1`, and a completed password change.
Authority always comes from the session — there is no branch parameter, so a branch
reads its own branch and no other. A closing of another branch is an invalid
request, exactly like a foreign settlement.

| Actor | Result |
|---|---|
| Branch account in its own branch | admitted |
| Branch account asking for another branch's closing | `400 invalid_request` |
| Warehouse (account `1`, location `1`) | `403 forbidden` |
| Session that must still change its password | `403 forbidden` |
| Retired branch or retired account | `403 forbidden` |

The consolidated read of every branch belongs to another vertical: this contract
publishes one branch, the one of the session.

## The selector (`GET /api/metrics?period=...`)

The metrics read chooses one period through `GET /api/metrics?period=...`. `period`
reads the same tokens the Compras contract reads (`all` and the closing `<id>`) plus
this contract's own computed window `current`; `pending` is a token of the shared
parser that is refused here.

| `period` | Period |
|---|---|
| absent, or `all` | every sale the branch ever made |
| `current` | the computed window from the cut of the last closed settlement to the instant of the read; published only when the branch has at least one closed settlement and no live one |
| `<id>` (a positive integer) | the settlement that id names: a closed one, or the live one the selector offers as the period in progress |
| `pending` | a token of the shared Compras parser, refused here as `400 invalid_request`: the pending balance is material bought and not yet delivered, not a stretch of time, and has no sales, no drawer and no envelope to state |

A query with any other key, a repeated key, an empty value, a bare separator, a
padded or zero id, or an id that names no settlement of this branch is
`400 invalid_request`. There is no default period other than the whole history, and
no value is ever guessed.

`GET /api/metrics` no longer publishes the branch's period list in its answer (S5).
The selector the screen offers — the fixed anchors plus the searchable, paginated
closed settlements — is read from `GET /api/metrics/periods` below. The chosen
`period` is still validated against the branch's own periods on the server, so a
closing id the branch does not have is refused exactly as before.

## The period list read (`GET /api/metrics/periods`)

The branch's period list is the searchable, paginated read that feeds the shared
period picker: `GET /api/metrics/periods` is a read-only `GET` with the same
branch-only authorization as `GET /api/metrics` (the warehouse and any other branch
answer `403 forbidden`, no session answers `401 unauthenticated`, a session that must
still change its password answers `403 password_change_required`). It uses the
session cookie and writes nothing, so no CSRF token is asked for.

### Query

Two optional keys, each at most once, with no other key admitted:

| Key | Contract |
|---|---|
| `search` | optional UTF-8 text of at most 128 characters and no NUL; the server trims it, and absent, empty or blank means no filter |
| `page` | optional canonical integer from `1` to `1000000`; default `1` |

A repeated key, a foreign key, a bare separator, an encoded alias (`%73earch`,
`%70age` or `page=%31`), an empty/padded/zero/negative/non-numeric `page`, a page
above the bound, or a `search` that is not UTF-8, contains a NUL or exceeds 128
characters is `400 invalid_request`. The page size is fixed at 12 closed
settlements; there is no `page_size` parameter.

### Answer

```json
{
  "search": "dic 2026",
  "page": 1,
  "page_size": 12,
  "total": 103,
  "pinned": [
    {"kind": "current", "closing_id": null, "from": "2026-12-22T12:00:00Z",
     "to": null, "label": "Desde el último corte"},
    {"kind": "pending", "closing_id": null, "from": null, "to": null, "label": "Pendiente"},
    {"kind": "all", "closing_id": null, "from": null, "to": null, "label": "Todo el historial"}
  ],
  "periods": [
    {"kind": "settlement", "closing_id": 104, "from": "2026-12-22T12:00:00Z",
     "to": "2027-01-05T12:00:00Z", "label": "Rendición #104"}
  ]
}
```

The answer has exactly these six keys. `search` repeats the accepted search text,
already trimmed; `page` and `page_size` state the page contract; `total` is every
closed settlement (`status='closed'`) that matches the search, not the page count.
`periods` is the page of matching closed settlements ordered by `cut_at DESC, id
DESC`; a page beyond the end answers `periods: []` with the real `total`. Each
`periods` entry uses the same period DTO the metrics and Compras contracts publish:
`kind`, `closing_id` (or null), `from` and `to` as RFC3339 instants (or null) and
`label`.

`pinned` holds the fixed anchors applicable to the branch, in the existing selector's
frozen order, and it is never filtered by the search:

| Anchor | Published when | Label |
|---|---|---|
| `current` | the branch has at least one closed settlement and no live settlement | `Desde el último corte` |
| `open` | the branch has a live settlement (`open`, `proposed` or `rejected`) | `En curso` |
| `pending` | always | `Pendiente` |
| `all` | always | `Todo el historial` |

### Search rule

The server matches the search case-insensitively and as a literal substring of the
text each closed settlement row renders: its label `Rendición #<id>` followed by the
day range the web shows, `D MMM YYYY → D MMM YYYY`, with the project's `periodDayText`
format (`es-BO` short lowercase month names — `ene`, `feb`, `mar`, `abr`, `may`,
`jun`, `jul`, `ago`, `sept`, `oct`, `nov`, `dic` — numeric day without leading zero
and numeric year, read in `America/La_Paz`). For example a settlement #104 from 22
December 2026 to 5 January 2027 renders `Rendición #104 22 dic 2026 → 5 ene 2027`,
so `104`, `#104`, `22 dic 2026`, `15 dic` (when present in its range) and `dic 2026`
all match. A literal `%` or `_` has no wildcard meaning.

## The answer

```json
{
  "period": {"kind": "open", "closing_id": 5, "from": "2026-11-01T12:00:00Z",
             "to": "2026-11-12T12:00:00Z", "label": "En curso"},
  "source": "live",
  "sales": {"total": "200.00", "batteries": "185.00", "cash": "100.00", "card": "50.00",
            "transfer": "20.00", "cheque": "30.00", "commission": "25.00", "sales": 4, "units": 4},
  "cash": {"opening": "500.00", "sales": "100.00", "expenses": "12.50", "effective": "-12.50",
           "expected": "587.50", "counted": null, "difference": null},
  "fund": {"opening": "0.00", "purchases": "0.00", "expected": "0.00", "counted": null,
           "difference": null, "replacement": null},
  "materials": {"used_units": 0, "used_delivered_units": 0, "scrap_milli": 0,
                "scrap_delivered_milli": 0, "materials": []},
  "top_models": [
    {"catalog_entry_id": 1, "brand": "TOYO", "model": "NS40ZL", "capacity_ah": "40",
     "units": 3, "money": "300.00"}
  ],
  "stock": {"units": 11},
  "today": {
    "since": "2026-11-01T12:00:00Z", "opening": "500.00", "sales": "240.00",
    "expenses": "12.50", "effective": "-12.50", "expected": "727.50",
    "rate": "4.50", "sold": "3200.00", "commission_base": "3000.00",
    "commission": "135.00",
    "movements": [
      {"kind": "aporte", "amount": "100.00", "occurred_at": "2026-11-01T12:00:00Z"},
      {"kind": "recaudacion", "amount": "150.00", "occurred_at": "2026-11-03T09:15:00Z"},
      {"kind": "gasto", "amount": "12.50", "occurred_at": "2026-11-04T18:40:00Z"}
    ]
  },
  "fund_today": {
    "since": "2026-11-01T12:00:00Z", "opening": "250.00", "purchases": "35.00",
    "effective": "-35.00", "balance": "215.00", "documents": 1, "used_units": 2,
    "scrap_milli": 1500
  }
}
```

The answer carries no `periods` key (S5): `period` is the chosen period and the list
the screen offers is read from `GET /api/metrics/periods` (fixed anchors and the
paginated closed settlements, with the same period DTO). The chosen period is still
validated against the branch's own periods before the answer is published.

`from` and `to` are the instants the database holds, at the precision it holds them:
the seconds are always stated and the fraction is published whenever the instant has
one (`2026-11-01T12:00:00.123456Z`). They are the window a screen asks the book of the
drawer for, so a bound truncated to the whole second would count the rows recorded in
the last fraction of a second on the wrong side of the window it describes.

`source` says where the numbers came from, and it is the only thing that decides
whether they move:

| `source` | Period | Numbers |
|---|---|---|
| `settlement` | a closed settlement | frozen: read from the closure, never recalculated |
| `live` | the settlement the branch is inside | derived on read, exactly like the branch's own workspace |
| `history` | every sale of the branch | frozen sales, no drawer at all |

Money is canonical two-decimal text (`"25000.00"`) and is validated by the client:
a response that does not close is rejected instead of shown.

### `sales`

`total`, `cash`, `card`, `transfer`, `cheque` and `commission` are the money of the
period by source, with the commission beside the drawer and never inside it.
`batteries` is how much of that `total` was sold in batteries: the rest of the
money is the other products of the catalogue, so `total - batteries` is what the
screen shows as its own reading, and an answer whose batteries exceed the total is
refused instead of shown. A settlement derives it from the sales of the same
stretch, which are immutable, so the split exists for a closed period too. For a
settlement they are the ones its closure froze; for the history they are derived
from the sales themselves. `sales` is how many documents the window holds and
`units` how many batteries they took off the shelf — the two numbers no document
holds. The window is half-open, `[period_start, cut_at)`, so a sale made at the cut
belongs to the next period and never to both.

### `cash`

The operational drawer: `opening` plus the cash the period collected plus the signed
effect of the movements the branch wrote in the window is `expected` — the drawer's one
rule, the same one the acta publishes as `expected_cash` and the book as `GET
/api/closings/cash-ledger`'s `expected`, so the card and the document of one period can
never state two numbers. That third term is published as its own key, `effective`, so the
card states the number it adds instead of leaving a client to re-derive it: `effective` is
the **signed** effect of every row of the window — `+` for an `aporte`, `−` for a `gasto`, a
`recaudacion` and the `devolucion` of a sale, and for a `correccion` the direction it
returns — and `opening + sales + effective` is exactly `expected`. For a settlement the
effect is the `cash_effective` the acta publishes, term for term. `expenses` is reported
**beside** the drawer and is never its third term: it is the net of the `gasto` rows alone,
so a return of a sale is money out of the drawer and no expense of the branch, and
subtracting `expenses` from a rule that already carries `effective` would count the expense
twice. `counted` is what the branch counted and
`difference` is that count against the expectation. Both are **null while nobody
counted**: a difference of zero would be a count that never happened.

### `fund`

The purchase envelope: `opening` (what it inherited from the previous closure),
`purchases` (the cash it spent inside the window), `expected`, and `counted` /
`difference` with the same nulls as the drawer. `replacement` is the amount the
warehouse left in it, which is the opening of the next period; it is null while the
warehouse has not stated it.

### `materials`

The third account of the period: `used_units` of batteries bought by model,
`scrap_milli` and its rows in thousandths of a kilogram, with what the warehouse
took of each (`delivered_milli`). `used_delivered_units` and `scrap_delivered_milli`
are **null as a whole while any line is uncounted**, so a half-counted sheet never
reads as delivered. A period that bought nothing publishes `used_units` 0, a
delivered count of 0 and an empty `materials` list, never a null; the whole history
publishes no material account at all.

This account reports what the period **signed**, and a material correction the branch
accepted after the closure is deliberately not folded into it (S4 of the settlement
contract, migration 078). A closed period is history: the metrics state the act of
that period, and the correction is a later balance movement, published beside its
settlement as the correction that produced it and folded into what a balance reads —
the next period's expectation, the used-battery stock and the purchases balance —
through the view `closing_material_delivery`. Rewriting the delivered quantity of a
signed period here would make the screen disagree with the acta it projects.

### `top_models`

The five models with the most units sold in the period, **ordered by units and not
by money**: the money of each row is the secondary reading. Equal units are broken
by brand, then model, then capacity in byte order, so the same period always
publishes the same ranking. A period that sold nothing publishes an empty list, not
an error and not five zeros.

### `stock`

`units` on the shelf of the branch today, whatever the period: `stock` is a state of
the shelf and not a total of the window, so it is the same number for every period.

### `today`

The drawer of the branch **today**, published by the three sources — `settlement`, `live`
and `history` — and never null. It is the one reading a branch whose settlements are all
closed would otherwise never see: the period in progress only exists while a settlement is
open, and a branch that is not inside one still holds cash in its drawer.

`since` is the cut of the **last closed settlement** of the branch: the instant the
database seeds the next opening from, and the same `closing_cash` the next settlement
inherits as its opening. It is **null** for a branch that never closed a settlement — there
is no cut to start from — and in that case the window is everything the branch ever did and
`opening` is `"0.00"`.

`opening`, `sales`, `expenses` and `effective` are the terms of the drawer's identity, so the
card and the acta of the same drawer cannot state two different numbers:

- `opening` is the `closing_cash` of the last closed settlement, which is what the database
  seeds a new opening with;
- `sales` is the sum of the `cash_amount` of the branch's sales with `created_at >= since`;
  card, transfer and cheque never entered the drawer and are not terms of this sum;
- `expenses` is the **net** expense of the window: the signed effect of its `gasto` and
  `correccion` rows, read from `branch_cash_ledger`, so a correction of an expense lowers it;
- `effective` is the signed effect of **every** row of the window: `+` for an `aporte`, `−`
  for a `gasto` or a `recaudacion`, and for a `correccion` the direction it returns.

`expected` is signed and is exactly `opening + sales + effective`, with the same arithmetic
the book of the branch uses (`GET /api/closings/cash-ledger`). Rows with a `closing_id` — the
aporte and the recaudacion a closure writes — are **not** terms of it (S5): those are the
acta's own contribution and collection, and counting them here would state the same money
twice.

`movements` lists the rows of the branch's cash ledger with `occurred_at >= since` — the
kinds `aporte`, `recaudacion`, `gasto` and `correccion` — oldest first, with its `kind`, its
`amount` (always positive, the stored fact), its `effective` (the signed term it contributes)
and the instant it happened as `occurred_at`. The list is bounded to the newest 50 rows, kept
in chronological order, so a long history cannot flood the answer; the expectation is derived
from the ledger and not from the list, so the bound never changes it — `effective` is the
window's own aggregate.

`rate`, `sold`, `commission_base` and `commission` are what the branch is **earning so far**:
the commission rate the warehouse configured for it, the total it sold in the same window, the
batteries of that total — the only base a commission is paid on — and the commission that rate
produces on that base, rounded exactly once. It is the rule the settlement itself applies, so the
card and the acta of a period being lived cannot disagree on the arithmetic.

`sold` is the **total sold**, not the cash: a card sale never enters the drawer, and the whole
sale stays in `sold` while only its battery lines enter `commission_base`, which is why the two
differ as soon as the period sold a product that is not a battery.

`rate` is **null** for a branch the warehouse never configured, and then `commission` is
`"0.00"`: the absence of a rate is a state of its own and never a zero percentage dressed as a
rate. A commission that is not its rate times `sold`, or a commission above zero with no rate
behind it, is a shape this server never wrote and the answer fails closed instead.

The commission is **not money in a box**: it is settled when the settlement is proposed and
until then it is a projection. It is never a term of `expected` and it is not part of
`fund_today` either — nothing in a drawer or in the purchase envelope holds it.

`today` is **not** required to equal `cash.expected` of a live period: the two are separate
statements of the same drawer and a sale landing between them moves one and not the other.
The client validates the identity *inside* `today` and never the equality between the two
reads.

### `fund_today`

The **purchase envelope of the branch today**, published by the three sources — `settlement`, `live`
and `history` — and never null. It is the second money box of the branch, apart from the drawer, and it
is the one reading a branch whose settlements are all closed would otherwise never see: the period in
progress only exists while a settlement is open, and a branch that is not inside one still holds money
in the envelope it buys with.

`since` is the cut of the **last closed settlement** of the branch, the same instant `today` starts
from, and it is **null** for a branch that never closed one — there is no cut to start from, so the
window is everything the branch ever did and `opening` is `"0.00"`.

`balance` is the branch's **book**, and it is the same arithmetic the acta of a settlement and the
tope of a purchase read (S5): `sum(effective)` of `purchase_fund_ledger` over the whole history of the
branch — the view that publishes one signed effect per movement. It is **not** derived as `opening −
purchases`: an `aporte` the warehouse loads, the founding of a branch or a correction also moves the
book, and a branch founded with a purchase fund and no settlement holds that fund, not zero. This is
the one place the card's balance comes from, so a branch the screen shows has a number the purchases
it pays with also honour.

`opening` and `effective` are the **breakdown** the card states, and they add up to `balance` with the
numbers on screen: `balance = opening + effective`.

- `opening` is what the last closed settlement left in the envelope, read by the same helper as its
  acta (the signed sum of the book at its `closed_at` when its closure wrote the movement that
  reconciled it, and the amount it stated otherwise). A branch that never closed a settlement
  inherits nothing, so `opening` is `"0.00"`;
- `effective` is the **signed effect of the movements of the window that belong to no settlement**:
  the `aporte`, `compra`, `correccion` and the backfilled rows with `occurred_at >= since` and no
  `closing_id`. The `reposicion`/`devolucion` a closure writes is left out because it is already
  inside `opening`, exactly as the drawer of today leaves out the transfers of an acta;
- `purchases` is the sum of the `paid_cash` of the branch's purchases with `created_at >= since` — the
  same column and the same window the settlement's own fund sums, with no counter-document filter, so a
  counter-document subtracts by construction and can leave the net itself negative. It is the **cash of
  the window's documents**, the volume they paid, and **not a term of `balance`**: a correction of a
  purchase moves `effective` and the document's net moves `purchases`, and the two need not agree.

A `balance` that `opening + effective` does not produce is a number this server never wrote, and the
answer fails closed. A balance that is zero or below is the end of the branch's buying: the screen says
with words that the branch cannot keep buying until the warehouse refills it.

`documents` is how many purchase documents the window holds — counter-documents included, because they
are documents of the branch — and `used_units` and `scrap_milli` are the batteries and the thousandths
of a kilogram those same documents bought, net of the counter-documents with the same netting the
Compras read applies: the counter-document is stored with a negative quantity and weight.

`fund_today` is **not** required to equal `fund` of a live period: the two are separate reads of the
same envelope and a purchase landing between them moves one and not the other. The client validates the
breakdown *inside* `fund_today` (`opening + effective = balance`) and never the equality between the two
reads.

## What this read does not publish

No profit, no margin, no stock rotation and no customer ranking. There is no
recorded cost of a sale, no movement ledger and no customer register, so those
numbers cannot be stated; the contract publishes what the documents hold.

## Refusals

| Status | Token | When |
|---|---|---|
| `400` | `invalid_request` | the query, the token or the closing id is not one this contract admits |
| `403` | `forbidden` | the identity is not a provisioned branch account of an active branch |
| `405` | `method_not_allowed` | anything but `GET`; `Allow: GET` |
| `503` | `service_unavailable` | the store is unreachable, or a persisted state the answer could not have been produced from fails closed |

Every answer carries `Cache-Control: no-store` and `X-Content-Type-Options:
nosniff`.
