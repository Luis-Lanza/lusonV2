# Compras: baterías usadas y chatarra (Purchases)

The branch buys material from whoever brings it: **used batteries**, identified
only by their model code, and **scrap**, bought by the kilogram. This is the
system's first **money-out** document, and it is a document of its own: a sale is
registered normally at full price, and buying from a customer is registered here,
afterwards, in this section. One same document serves a purchase next to a sale
and a customer who only comes to sell.

A used battery is **never resold**. It does not enter the catalogue, the point of
sale, the price matrix or `inventory_balances`; what it produces is a record of
what was received and of what it cost, which is what closes the month's accounts.
Nothing about the person who brings the material is recorded: the document names
the model or the material and the price, and nothing else.

Utility of the received totals is **derived, never stored**: every read below is
the sum of the persisted lines, so a reversal nets out by construction and there
is no second balance to drift.

## Authorization

The authenticated identity must be a completed **branch** session: an account with
`id > 1` assigned to an active location with `id > 1`, and a completed password
change. Authority always comes from the session — the request body never carries
an actor, a branch or a location. The warehouse (`Almacén`, account `1` with
location `1`) receives `403 forbidden` on every route of this contract.

| Actor | Result |
|---|---|
| Branch account in its own branch | admitted |
| Branch account of another branch | `403 forbidden` |
| Warehouse (account `1`, location `1`) | `403 forbidden` |
| Session that must still change its password | `403 forbidden` |
| Retired branch or retired account | `403 forbidden` |

## Formats

Money is a **canonical decimal string** with exactly two decimals (`"25000.00"`),
stored in `numeric(12,2)`, never parsed into a binary float, and admits at most
twelve significant digits. Weight is a **canonical decimal string** with exactly
three decimals (`"12.400"`), stored in `numeric(12,3)`: the request may send
`"12.4"`, the answer is always `"12.400"`. A model code is trimmed and upper-cased
and must match `^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$` (`NS60ZL`, `12N5-3B`, `12N6,5_3B`).
The comma is admitted because the catalogue itself serves codes such as `12N6,5_3B`
and `YB6,5_BS`.

Line and document amounts:

- a used line amount is `quantity × unit_price`, exact;
- a scrap line amount is `kg × price_per_kg` rounded **half up** to the cent,
  the rounding this contract accepts and its tests pin;
- the document `total` is the sum of every line amount, and
  `paid_cash + paid_transfer` must equal it exactly.

## The purchase fund

A branch keeps a second envelope of physical money, apart from the till, that only
buys used batteries and scrap. It has **a book of its own** — `branch_fund_movements`,
whose signed reading is the view `purchase_fund_ledger` — and its **balance is the sum of
that reading** and is computed nowhere else. A purchase is paid from it, so the two
amounts are not interchangeable: `paid_transfer` is zero and `paid_cash` is the whole
total.

A branch purchase **writes its own movement**, in the same transaction as the document and
by the database's own rule, so no client can register a purchase that never charged the
fund: a document paid in cash appends a `compra` of its `paid_cash`, signed by the
account that registered it and described with its own id and the material it bought
(`Compra 42: Cobre, NS60ZL`). A document that pays no cash writes nothing at all: a zero
is the empty sum of a book and not a movement to explain. A **counter-document** appends
the opposite — a `correccion` with direction `reduce` that answers the `compra` of its original for
the same amount, so the money comes back (`Corrección 51 de la compra 42: Cobre, NS60ZL`).

The fund can never pay more than it holds: a document whose `paid_cash` exceeds the
balance is refused, and the refusal names **both numbers** — what the fund holds and what
the purchase asks — so the screen can say *«el fondo tiene Bs X, la compra pide Bs Y»*.
The tope is decided under the per-branch lock of the settlement (`340251`), so two
purchases of one branch cannot both fit in the same remaining amount, and it never runs
beside the closure that replaces the fund.

A fund that was **never stated is zero**, not unknown. There is no exception any more:
a branch whose book is empty holds nothing and its purchase is refused, exactly like a
branch that has spent everything it had. The fund is fed by the closing that states its
`reposicion` or takes back a `devolucion`, by the founding of the branch (`aporte`) and by
the branch's own `aporte` and `correccion` movements registered through the settlement
contract below; this contract only spends it.

## Fund movements of the branch

The branch registers money it puts into its own purchase fund and corrects a wrong fund
movement through the branch-only routes of the settlement contract (migrations 048/052/053/054/101,
S1–S5, S8–S9). The warehouse has no purchase fund of its own (`403 forbidden`), the branch is
always the session's own and the instant is the database's:

| Route | Method | Result |
|---|---|---|
| `/api/closings/fund-movements` | POST | 201 with the recorded `aporte` of the purchase fund |
| `/api/closings/fund-corrections` | POST | 201 with the recorded `correccion` of one fund movement |
| `/api/closings/fund-ledger` | GET | 200 with the fund book over one window and the whole-book balance |

`POST /api/closings/fund-movements` accepts exactly
`{"kind":"aporte","amount":"<canonical decimal>","description":"<text>"}`. `kind` accepts only
`aporte`: there is no manual money-out kind (S2), money leaves the fund only through a purchase's
`compra` or a closure's `devolucion` (the database still refuses a branch-written `devolucion`
with LF001). The amount is canonical two-decimal text greater than zero and the description is
canonical non-blank text of at most 500 characters. The answer is the movement with `id`,
`branch_location_id`, `kind`, `amount`, `description`, `occurred_at` and
`created_by_account_id`; refusals are `400 invalid_request`, `403 forbidden`,
`409 branch_frozen` (LC001) and `503 service_unavailable`, and none writes anything nor touches
`branch_cash_movements`.

`POST /api/closings/fund-corrections` accepts exactly
`{"corrects_id":<id>,"new_amount":"<canonical decimal>","description":"<text>"}` — the old
`amount` key is gone. `new_amount` is the corrected value of the original movement: a canonical
two-decimal amount ≥ 0 with no upper cap (it may be above the original), and `description` is
canonical non-blank text of at most 500 characters. Under the branch advisory lock (`340251`) the
server reads the original movement's current **net** value (its magnitude plus the effect of the
corrections already answering it, in the original direction) and appends a `correccion` with
`amount = |new_amount − net|` and a `direction`: `reduce` (opposite effect to the original) when
`new_amount < net`, and `increase` (same effect as the original) when `new_amount > net`. An
`increase` of an `aporte` adds money to the fund while an `increase` of a `compra` takes more out,
and a `reduce` of an `aporte` takes money back out while a `reduce` of a `compra` returns it. When
`new_amount == net` the route answers `409 correction_no_change` and writes nothing. The answer adds
`corrects_id`, `direction` and the signed `effect`. A `reduce` never takes the answered movement's
net below zero (LF002), a `correccion` is never corrected (LF001), and the fund never goes negative
(LF003). Refusals: `400 invalid_request` for a malformed body, `400 correction_target_invalid` for
an unknown, foreign or non-correctable target, `409 correction_no_change` for an unchanged value,
`409 branch_frozen`, `403 forbidden`, `409 fund_insufficient` with `balance` and `requested`, and
`503 service_unavailable`. The direction belongs to the movement (`branch_fund_movements.direction`,
migration 101): every historical correction is `reduce`, and the purchase reversal writes `reduce`.

`GET /api/closings/fund-ledger?from=<RFC3339>&to=<RFC3339>` returns
`{since,until,balance,truncated,movements[]}`. Both bounds are optional and at most once with the
same query rules as the drawer's book (unknown, repeated or empty keys are `400 invalid_request`).
Each movement states `id`, `kind`, the signed `effect` (`aporte`/`reposicion` add, `compra`/`devolucion`
subtract, a `correccion` follows its own direction — opposite for `reduce`, same for `increase`),
`amount`, `description`, `occurred_at`, the author (`created_by_account_id` and
`created_by_username`) and `corrects_id` (`null` except on a correction). The list keeps the newest
500 rows of the range, oldest first, and `truncated` states that the range holds more; `balance` is
always the signed sum of the whole book.

The settlement's **Fondo esperado** (`purchase_fund_expected`) is the one rule: its
`purchase_fund_opening` plus the signed effect of the period's non-closing fund movements. A
`compra` subtracts, an `aporte` and a `reposicion` add, a `devolucion` subtracts, and a
`correccion` follows its own direction — opposite for `reduce`, same for `increase` — including the
purchase reversal's correction, which is `reduce`. A movement at exactly `period_start` belongs to
the opening and not to the window when that instant is the previous closure's `closed_at` (the
legacy opening row of migration 048); the first period, whose boundary is its earliest activity
among sales, drawer movements and fund movements, includes a fund movement at that initial instant.
New proposed, rejected and closed settlements freeze the expectation derived at proposal and
closure, while a historical non-open settlement keeps the expectation it published under the
previous `opening - purchases_cash` formula; closed actas are never recalculated, and a later
movement belongs to the following period, whose opening is the fund the closure left.

On the Compras screen (`#/compras`) the fund is visible in the **Fondo** tab beside *Baterías
usadas*, *Chatarra* and *Documentos*: it shows the available fund balance (the book's balance) and
the movements with moment, kind, description/reason, author, signed amount (green in, red out) and
the *Corregir* action on every movement that is not a correction. The row of actions carries
**Registrar movimiento** beside *Registrar compra*; its dialog offers **Aporte** with *Monto en
bolivianos* and *Motivo*, using the same validation and format as Caja operativa (canonical two
decimals, greater than zero, mandatory motive; the system stamps moment and author) and the same
success tone. Each correctable row opens *Corregir el movimiento #N* showing the movement's current
value (net of the corrections answering it) and its original amount, with *Monto nuevo* (the
corrected value of the original movement: canonical decimal up to two decimals, ≥ 0 and no upper
cap), a live preview of the amount and the direction to register («Se registrará una corrección de
Bs X a la baja/a la suba») and *Motivo de la corrección*. A new amount equal to the current value
is not a correction and is refused in the form; the system sends `new_amount` as such to
`POST /api/closings/fund-corrections` (the server computes the amount and direction under the lock
and answers `409 correction_no_change` if the state was stale). The Caja operativa correction
dialog is unchanged. While a live settlement freezes the branch the screen shows the frozen notice
and refuses both actions (`409 branch_frozen`); a `409 fund_insufficient` refusal shows the balance
and the requested amount in the same pattern as `drawer_insufficient`.

## The document

`purchases` — branch, model, note (≤500), `total`, `paid_cash`, `paid_transfer`,
the account that received it, `created_at`, and the reversal binding
(`reverses_purchase_id`, `reason`). `purchase_used_lines` holds one line per model
code (`quantity`, `unit_price`); `purchase_scrap_lines` holds one line per
material (`kg`, `price_per_kg`). `materials` is reference data: `1 Cobre`,
`2 Aluminio`, `3 Plomo`, `4 Bronce`, all in kilograms.

A document is **immutable**, carries **at least one line** between the two kinds,
and is corrected only by a **counter-document** that mirrors it exactly: the same
lines with negated `quantity` and `kg`, the same prices, negated `total`,
`paid_cash` and `paid_transfer`, and a stated `reason`. At most one counter-document
exists per original, both stay visible forever, and a counter-document is itself
immutable and can never be reversed.

A refused document writes nothing. The database decides the branch, the totals,
the sign rules and the mirror; the boundary publishes only its SQLSTATE
(`LP001` branch only, `LP002` totals mismatch, `LP003` reversal does not mirror,
`LP004` already reversed, `LP005` line or sign rule, `LP006` the purchase fund
refuses a document that is not paid in cash, `LC001` a live settlement holds the branch,
`LF003` the fund of the branch cannot pay the amount the document asks). The `LP006` refusal is
published as `invalid_request`: the document cannot be admitted as it stands. The `LC001` refusal
is the branch's own state, so it is published as `409 branch_frozen`, the same token the closing
layer publishes it with. The `LF003` refusal is published as `fund_insufficient` with the balance
and the requested amount beside the code, because both numbers are what the branch acts on.

This document moves **no** `inventory_balances` row and extends no realtime
scope: the received totals are read on request by the screen that shows them.

## Routes

Every answer is JSON with `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`. A mutation requires the session's CSRF token
exactly as the other mutation routes do, and a `Content-Type` of exactly
`application/json` (an optional `charset=utf-8` only). The body is decoded token by
token: unknown keys, duplicate keys, wrong types and trailing input are
`400 invalid_request`.

### `POST /api/purchases`

```json
{
  "operation_key": "5f0b1c2d3e4f5a6b",
  "note": "",
  "used_lines": [{"model": "NS60ZL", "quantity": 1, "unit_price": "25000.00"}],
  "scrap_lines": [{"material_id": 1, "kg": "12.400", "price_per_kg": "8000.00"}],
  "paid_cash": "124200.00",
  "paid_transfer": "0.00"
}
```

`operation_key` matches `^[A-Za-z0-9_-]{16,128}$`. Either line array may be empty,
but not both. At most 190 lines per kind; `quantity` is `1..1000000`; money is
greater than zero; `kg` is greater than zero; `material_id` must exist. The same
operation key with the same payload answers the persisted document (`201`); with a
different payload it is `409 retry_conflict` and never a second document.

The answer is the persisted document:

```json
{
  "id": 7,
  "location_id": 2,
  "note": "",
  "total": "124200.00",
  "paid_cash": "124200.00",
  "paid_transfer": "0.00",
  "created_by_account_id": 3,
  "created_at": "2026-11-11T18:20:00Z",
  "reverses_purchase_id": null,
  "reversed_by": null,
  "reason": "",
  "used_lines": [{"model": "NS60ZL", "quantity": 1, "unit_price": "25000.00", "amount": "25000.00"}],
  "scrap_lines": [{"material_id": 1, "name": "Cobre", "kg": "12.400", "price_per_kg": "8000.00", "amount": "99200.00"}]
}
```

A counter-document answers the same shape with negative `quantity`, `kg`, `amount`,
`total`, `paid_cash` and `paid_transfer`, `reverses_purchase_id` set and a non-empty
`reason`. Used lines are ordered by model code, scrap lines by `material_id`.

### `GET /api/purchases?page=1&page_size=25&period=...`

`page` is `1..1000000`, `page_size` is one of `10`, `25`, `50`, and `25` when
absent. Newest first.

`period` chooses the stretch of the listing. It accepts the same tokens the
purchases contract reads: `pending` (the open balance: every document of the branch,
with the balance derived from the closed settlements), `all` (the whole history; the
default when the key is absent) and a positive closing `<id>` (a closed settlement of
the branch, or the live settlement the selector offers as `En curso`). Another key, a
repeated key, an empty value, a padded or zero id, or a closing id that names no
settlement of this branch is `400 invalid_request`, never an empty list.

```json
{
  "page": 1,
  "page_size": 25,
  "total_purchases": 3,
  "purchases": [
    {"id": 7, "created_at": "2026-11-11T18:20:00Z", "total": "124200.00",
     "reverses_purchase_id": null, "reversed_by": null, "used_units": 1, "scrap_lines": 1}
  ],
  "period": {"kind": "pending", "closing_id": null, "from": null, "to": null,
             "label": "Pendiente"},
  "totals": {"money": null, "used_units": "0", "scrap_kg": "0.000"},
  "balance": {
    "used": [{"model": "NS60ZL", "bought": "3", "delivered": "2", "balance": "1"}],
    "scrap": [{"material_id": 1, "bought": "10.000", "delivered": "4.000", "balance": "6.000"}]
  }
}
```

The answer carries `period` (the chosen period, using the shared period DTO), the
`totals` of that period and, only for the pending period, the `balance` of the branch
(`null` under any other period). It no longer publishes a `periods` key (S5): the
selector list — fixed anchors plus the searchable, paginated closed settlements — is
read from `GET /api/metrics/periods`, which publishes `pinned` and `periods` with the
same period DTO (`kind`, `closing_id`, `from`, `to`, `label`). The chosen `period` is
still validated against the branch's own periods, so an id the branch does not have
is refused exactly as before.

`used_units` is the sum of the used quantities of the document (negative for a
counter-document) and `scrap_lines` is how many scrap lines it carries.

### `GET /api/purchases/{id}`

The persisted document exactly as `POST` answers it. An id that is not a positive
integer, does not exist, or belongs to another branch is `404 not_found`.

### `POST /api/purchases/{id}/reverse`

```json
{"operation_key": "6a7b8c9d0e1f2a3b", "reason": "pesaje mal tipeado"}
```

The client never supplies lines: they are derived from the persisted original.
`reason` is trimmed and must be `1..500` characters. The answer is the
counter-document with `201`. A target that is already reversed, or that is itself a
counter-document, is `409 already_reversed`; an unknown or foreign target is
`404 not_found`; the same operation key with the same target and reason is a
replay and answers the persisted counter-document.

### `GET /api/purchases/models`

```json
{"models": ["12N5-3B", "NS40ZL", "NS60ZL"]}
```

Every published value is a **canonical model code** — trimmed and upper-cased, exactly the
form the document accepts — so `N100solar` is published as `N100SOLAR`. The distinct
canonical codes of the active catalogue entries (`deleted_at IS NULL`) are ordered
ascending and deduplicated across brands — "modelos sin repetir entre marcas" — so one code
under two brands, or typed in two cases, is one entry. There
is no mirror list to maintain: a model created in the catalogue appears here by
itself. A model that is not in the catalogue is still typed freely in a purchase
and then shows up in `GET /api/purchases/received`, never in this list.

### `GET /api/purchases/materials`

```json
{"materials": [{"id": 1, "name": "Cobre"}, {"id": 2, "name": "Aluminio"},
                {"id": 3, "name": "Plomo"}, {"id": 4, "name": "Bronce"}]}
```

Reference data, ordered by id, all weighed in kilograms.

### `GET /api/purchases/last-prices`

The anchor the counter shows next to each input: the most recent price paid for a
model and for a material in this branch, taken from the latest line with a positive
quantity of a document that is not a counter-document.

```json
{
  "models": [{"model": "NS60ZL", "unit_price": "25000.00", "purchased_at": "2026-11-10T14:02:00Z"}],
  "materials": [{"material_id": 1, "price_per_kg": "8000.00", "purchased_at": "2026-11-10T14:02:00Z"}]
}
```

A model or material never bought in this branch is simply absent from its array.

### `GET /api/purchases/received`

What the branch has received, derived from every persisted document of the branch
(counter-documents net out):

```json
{
  "used": [{"model": "NS60ZL", "quantity": 12, "value": "300000.00"}],
  "scrap": [{"material_id": 1, "name": "Cobre", "kg": "120.500", "value": "964000.00"}]
}
```

`value` is the sum of the line amounts, so it is the money the branch spent. Rows
whose net quantity or weight is zero are omitted; used rows are ordered by model
code and scrap rows by `material_id`.

## Refusals

| Status | Token | When |
|---|---|---|
| `400` | `invalid_request` | a shape, bound, decimal or rule of this contract is broken |
| `403` | `forbidden` | the identity is not a provisioned branch account of an active branch |
| `404` | `not_found` | the document is unknown, foreign to the branch, or the path is ambiguous |
| `409` | `retry_conflict` | the operation key already exists with a different payload |
| `409` | `already_reversed` | the target already has its counter-document, or is one |
| `409` | `branch_frozen` | the branch is held by a live account settlement and registers nothing (the same token the closing layer publishes for that fact) |
| `409` | `fund_insufficient` | the fund of the branch holds less than the document asks: `balance` and `requested` travel beside the code |
| `503` | `service_unavailable` | the store is unreachable or the persisted state fails closed |
